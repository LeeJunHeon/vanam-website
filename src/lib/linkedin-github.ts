// LinkedIn 자동 게시 — GitHub 커밋(Git Data API). api/linkedin/ingest 만 쓴다.
//
// 한 요청에서 만든 글들은 하나의 커밋으로 묶는다: blob(파일마다) → tree(base_tree 위에) → commit → ref 갱신(fast-forward 만).
//   ref 갱신이 충돌(422·409 — 그사이 다른 커밋이 main 에 올라감)이면 최신 main 위에서 한 번 더 시도한다(blob 은 재사용).
//   force:false 라 남의 커밋을 덮어쓰는 일은 없다.
//
// 토큰은 호출부가 cloudflare:workers env 의 GITHUB_BLOG_TOKEN 에서 읽어 인자로 넘긴다(fine-grained · 이 저장소 contents 쓰기만).
// ⚠ 토큰·응답 본문은 로그·오류 문구에 싣지 않는다 — 상태 코드와 단계 이름만 돌려준다.
// ⚠ 하위 요청 수: 파일 n개면 n + 5회(충돌 재시도 시 +5 + 경로 재확인 n · 응답 끊김 시 ref 재확인 +1). 호출 수는 counter 로 센다.

const OWNER = 'LeeJunHeon';
const REPO = 'vanam-website';
const BRANCH = 'main';
const API = `https://api.github.com/repos/${OWNER}/${REPO}`;
const TIMEOUT_MS = 15_000;

export type SubCounter = { n: number };
type Gh = { ok: true; status: number; data: any } | { ok: false; status: number; error: string };

async function gh(token: string, counter: SubCounter, method: string, path: string, body?: unknown): Promise<Gh> {
  counter.n++;
  try {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'vanam-blog-ingest',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return { ok: false, status: res.status, error: `http_${res.status}` };
    }
    return { ok: true, status: res.status, data: res.status === 204 ? null : await res.json() };
  } catch (e) {
    const name = (e as { name?: unknown } | null)?.name;
    return { ok: false, status: 0, error: name === 'TimeoutError' ? 'timeout' : 'fetch_error' };
  }
}

/**
 * main 에 그 경로의 파일이 있는가. true/false · 토큰 거부(401·403)면 'auth' · 그 밖의 확인 실패면 null.
 * (contents API — 404 면 없음)
 */
export async function pathExists(token: string, counter: SubCounter, path: string): Promise<boolean | null | 'auth'> {
  const r = await gh(token, counter, 'GET', `/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${BRANCH}`);
  if (r.ok) return true;
  if (r.status === 404) return false;
  if (r.status === 401 || r.status === 403) return 'auth';
  return null;
}

export type CommitResult = { ok: true; sha: string } | { ok: false; error: string };

/** 파일들을 main 에 한 커밋으로 올린다. */
export async function commitFiles(
  token: string,
  counter: SubCounter,
  files: { path: string; content: string }[],
  message: string,
): Promise<CommitResult> {
  // 1) blob — 파일마다 한 번(충돌 재시도 때 재사용)
  const blobs: { path: string; sha: string }[] = [];
  for (const f of files) {
    const b = await gh(token, counter, 'POST', '/git/blobs', { content: f.content, encoding: 'utf-8' });
    if (!b.ok || typeof b.data?.sha !== 'string') return { ok: false, error: `blob:${b.ok ? 'no_sha' : b.error}` };
    blobs.push({ path: f.path, sha: b.data.sha });
  }
  let last = 'unknown';
  for (let attempt = 0; attempt < 2; attempt++) {
    // 2) 지금 main 의 커밋·트리
    const ref = await gh(token, counter, 'GET', `/git/ref/heads/${BRANCH}`);
    const head = ref.ok ? ref.data?.object?.sha : undefined;
    if (typeof head !== 'string') return { ok: false, error: `ref:${ref.ok ? 'no_sha' : ref.error}` };
    const cm = await gh(token, counter, 'GET', `/git/commits/${head}`);
    const baseTree = cm.ok ? cm.data?.tree?.sha : undefined;
    if (typeof baseTree !== 'string') return { ok: false, error: `base_commit:${cm.ok ? 'no_tree' : cm.error}` };
    // 재시도면 그사이 올라간 커밋에 같은 경로가 생겼는지 본다 — base_tree 위에 얹으면 남의 파일을 조용히 덮어쓰게 되므로
    if (attempt > 0) {
      for (const b of blobs) {
        const ex = await pathExists(token, counter, b.path);
        if (ex !== false) return { ok: false, error: ex === true ? 'slug_conflict' : `recheck:${ex ?? 'failed'}` };
      }
    }
    // 3) 트리 — base_tree 위에 새 파일만 얹는다(다른 파일은 그대로)
    const tree = await gh(token, counter, 'POST', '/git/trees', {
      base_tree: baseTree,
      tree: blobs.map((b) => ({ path: b.path, mode: '100644', type: 'blob', sha: b.sha })),
    });
    if (!tree.ok || typeof tree.data?.sha !== 'string') return { ok: false, error: `tree:${tree.ok ? 'no_sha' : tree.error}` };
    // 4) 커밋
    const commit = await gh(token, counter, 'POST', '/git/commits', { message, tree: tree.data.sha, parents: [head] });
    if (!commit.ok || typeof commit.data?.sha !== 'string') return { ok: false, error: `commit:${commit.ok ? 'no_sha' : commit.error}` };
    // 5) ref 갱신 — fast-forward 만(force:false). 충돌이면 한 번 더.
    const upd = await gh(token, counter, 'PATCH', `/git/refs/heads/${BRANCH}`, { sha: commit.data.sha, force: false });
    if (upd.ok) return { ok: true, sha: commit.data.sha };
    // 응답이 끊기거나(시간 초과) 5xx 여도 GitHub 에는 반영됐을 수 있다 — main 을 다시 읽어 우리 커밋이면 성공으로 본다
    //   (실패로 처리하면 다음 요청이 같은 글을 다른 slug 로 한 번 더 게시한다)
    if (upd.status === 0 || upd.status >= 500) {
      const again = await gh(token, counter, 'GET', `/git/ref/heads/${BRANCH}`);
      if (again.ok && again.data?.object?.sha === commit.data.sha) return { ok: true, sha: commit.data.sha };
    }
    last = `ref_update:${upd.error}`;
    if (upd.status !== 422 && upd.status !== 409) break;
  }
  return { ok: false, error: last };
}
