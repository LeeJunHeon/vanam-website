// Cloudflare 빌드 결과 구글챗 알림 — 판정·문구(순수 함수). 실행·전송은 scripts/ci-run.mjs, 테스트는 scripts/test-ci-notify.mjs.
//
// 왜: 자동 게시(api/linkedin/ingest)는 커밋 직후 "📰 LinkedIn 글 자동 게시" 알림을 보낸다 — 그때는 빌드 전이라 배포 결과를 모른다.
//   2026-12-17 첫 실제 실행에서 Cloudflare 빌드가 실패해 글이 사이트에 없었는데, 실패 알림이 없었다.
//   그래서 Cloudflare 빌드의 각 단계(build · verify · deploy)가 끝날 때 결과를 이어서 보낸다.
//
// 보내는 때(main 의 Cloudflare 빌드 — WORKERS_CI=1 · WORKERS_CI_BRANCH=main — 이고 빌드 변수 CI_CHAT_WEBHOOK 이 있을 때만):
//   · 실패: build · verify · deploy 중 한 단계라도 실패 → "❌ 사이트 빌드 실패"(단계 · 검사 스크립트 · 오류 마지막 줄 · 커밋 ·
//     아직 사이트에 없는 새 블로그 글).
//   · 성공: 이번 배포로 새 블로그 글이 처음 사이트에 실렸을 때만, 라이브가 이번 빌드로 바뀐 것을 확인한 뒤 "✅ 사이트 반영 완료 — N건".
//     새 글 판정은 커밋 메시지가 아니라 지난 배포의 공개 기록과의 비교(dist/indexnow-targets.json 의 '새 주소')로 한다 —
//     자동 게시 커밋의 빌드가 실패하고 다음 커밋에서 함께 배포돼도 잡힌다.
//
// ⚠ 웹훅 값은 인자로만 받고, 로그·문구·오류에 싣지 않는다. 오류 꼬리 글에 값이 섞여 있으면 지운다(scrubSecrets).
import { WEBHOOK_HOST, SECRET_RES } from '../../src/lib/source-guard.js';

/** 빌드 전용 변수 이름(Cloudflare Workers Builds → Build variables and secrets). 런타임 코드는 이 이름을 읽지 않는다. */
export const CI_WEBHOOK_VAR = 'CI_CHAT_WEBHOOK';
export const SITE = 'https://vanam.co.kr';
export const PRODUCTION_BRANCH = 'main';
export const TAIL_LINES = 20;
export const TAIL_MAX_CHARS = 1500;
/** 구글챗 메시지 본문 상한(4,096자)보다 넉넉히 작게 */
export const MESSAGE_MAX_CHARS = 3800;
export const PHASES = ['build', 'verify', 'deploy'];

/**
 * 이 실행에서 알림을 보낼지. 값은 돌려주지 않는다(있는지만).
 * @param {Record<string, string | undefined>} env
 * @returns {{ enabled: boolean, reason: string }}
 */
export function notifyDecision(env) {
  if (env.WORKERS_CI !== '1') return { enabled: false, reason: 'WORKERS_CI=1 이 아니다(로컬 빌드) — 알리지 않는다' };
  if (env.WORKERS_CI_BRANCH !== PRODUCTION_BRANCH) return { enabled: false, reason: `WORKERS_CI_BRANCH ≠ ${PRODUCTION_BRANCH} — 미리보기 빌드라 알리지 않는다` };
  if (!cleanWebhook(env[CI_WEBHOOK_VAR])) return { enabled: false, reason: `빌드 변수 ${CI_WEBHOOK_VAR} 없음 — 알리지 않는다` };
  return { enabled: true, reason: `프로덕션 빌드(WORKERS_CI=1 · ${PRODUCTION_BRANCH}) · ${CI_WEBHOOK_VAR} 있음 — 결과를 알린다` };
}

/** 대시보드 입력칸에서 섞여 들어온 공백·따옴표 정리(chat-send.ts 와 같은 규칙). @param {unknown} raw */
export function cleanWebhook(raw) {
  return typeof raw === 'string' ? raw.trim().replace(/^["']|["']$/g, '') : '';
}

/**
 * package.json 의 단계 명령(… && …) → 명령 목록. verify:steps 등이 목록의 유일한 자리다.
 * 따옴표('·")·백슬래시 밖의 && 에서만 나눈다(node -e "a && b" 는 한 단계). || · ; · 따옴표 짝 안 맞음은 오류 —
 * npm 의 셸 해석과 다르게 나눠 다른 명령을 돌리지 않게.
 * @param {string} chain
 */
export function splitSteps(chain) {
  if (typeof chain !== 'string' || !chain.trim()) throw new Error('단계 명령이 비어 있다');
  const steps = []; let cur = ''; let q = null;
  for (let i = 0; i < chain.length; i++) {
    const c = chain[i];
    if (q) { cur += c; if (c === '\\' && q === '"') { cur += chain[++i] ?? ''; } else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '\\') { cur += c + (chain[++i] ?? ''); continue; }
    if (c === '&' && chain[i + 1] === '&') { steps.push(cur.trim()); cur = ''; i++; continue; }
    if (c === '|' || c === ';') throw new Error(`따옴표 밖의 ${c} 는 지원하지 않는다(&& 만)`);
    cur += c;
  }
  if (q) throw new Error('따옴표 짝이 맞지 않는다');
  steps.push(cur.trim());
  if (steps.some((x) => !x)) throw new Error('빈 단계가 있다');
  return steps;
}

/** 명령 → 사람이 읽는 검사 이름(node scripts/x.mjs → scripts/x.mjs). @param {string} cmd */
export function stepLabel(cmd) {
  const m = /^node\s+([^-\s]\S*)/.exec(cmd); // node -e … 처럼 첫 인자가 옵션이면 명령 전체
  return m ? m[1] : cmd;
}

/** ANSI 색 코드 제거. @param {string} s */
const stripAnsi = (s) => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

/**
 * 비밀값 지우기 — 웹훅 값 자체 · 구글챗 웹훅 주소 모양 · key=/token= 쿼리.
 * @param {string} text @param {string[]} secrets 지울 값들(빈 값은 무시)
 */
export function scrubSecrets(text, secrets = []) {
  let s = String(text ?? '');
  for (const v of secrets) if (v && v.length >= 8) s = s.split(v).join('[비밀값]');
  s = s.replace(new RegExp(`https?://${WEBHOOK_HOST.replace(/\./g, '\\.')}\\S*`, 'g'), '[웹훅 주소]');
  s = s.replace(/([?&](?:key|token)=)[^&\s]+/gi, '$1[비밀값]');
  // source-guard 의 비밀값 모양(Google 새로고침 토큰·클라이언트 비밀 · Cloudflare 토큰 · 이름에 값이 붙은 모양)
  for (const re of SECRET_RES) s = s.replace(new RegExp(re.source, 'g'), '[비밀값]');
  return s;
}

/**
 * 웹훅 값에서 지워야 할 조각 — 주소 전체 · 쿼리 값(key · token 등) 각각 · 쿼리 없는 주소. 8자 미만 조각은 뺀다(흔한 글자를 지우지 않게).
 * @param {string} webhook
 */
export function webhookSecrets(webhook) {
  const w = cleanWebhook(webhook);
  if (!w) return [];
  const out = [w, w.split('?')[0]];
  for (const part of (w.split('?')[1] ?? '').split('&')) {
    const v = part.slice(part.indexOf('=') + 1);
    out.push(v);
    try { out.push(decodeURIComponent(v)); } catch { /* 깨진 인코딩 — 원문만 */ }
  }
  return [...new Set(out)].filter((x) => x.length >= 8).sort((a, b) => b.length - a.length);
}

/** 이름이 비밀값처럼 보이는 환경 변수(…TOKEN · …SECRET · …KEY · …PASSWORD · …WEBHOOK · …AUTH · …CREDENTIAL) */
export const SECRET_ENV_NAME_RE = /(TOKEN|SECRET|KEY|PASSWORD|PASSWD|WEBHOOK|AUTH|CREDENTIAL|PRIVATE)/i;
/**
 * 빌드 환경의 비밀값 후보 — 이름이 비밀값처럼 보이는 변수의 값(8자 이상). 배포 단계(wrangler)는 CLOUDFLARE_API_TOKEN 같은 값을 가진 채 돈다.
 * @param {Record<string, string | undefined>} env
 */
export function envSecrets(env) {
  return Object.entries(env ?? {}).filter(([k, v]) => SECRET_ENV_NAME_RE.test(k) && typeof v === 'string' && v.trim().length >= 8).map(([, v]) => v.trim());
}

/**
 * 오류 꼬리 글 — 마지막 n줄(빈 줄 제외), 글자 수 상한, 비밀값 지움.
 * @param {string} output @param {{ lines?: number, maxChars?: number, secrets?: string[] }} [o]
 */
export function errorTail(output, { lines = TAIL_LINES, maxChars = TAIL_MAX_CHARS, secrets = [] } = {}) {
  const all = scrubSecrets(stripAnsi(String(output ?? '')), secrets).split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim());
  let out = all.slice(-lines).join('\n');
  if (out.length > maxChars) out = '…' + out.slice(out.length - maxChars + 1);
  return out;
}

/** 출력 꼬리만 들고 있는 버퍼(긴 빌드 로그를 다 담지 않게). @param {number} [max] */
export function tailBuffer(max = 64 * 1024) {
  let buf = '';
  return {
    push(chunk) { buf += String(chunk); if (buf.length > max) buf = buf.slice(buf.length - max); },
    text: () => buf,
  };
}

const blogPath = (slug) => `/blog/${slug}/`;
export const koPostUrl = (slug) => `${SITE}/ko/blog/${slug}/`;

/**
 * 아직 사이트(지난 배포)에 없는 새 블로그 글 — 실패 알림용.
 * @param {Record<string, unknown> | null} liveRecord 라이브 공개 기록(/sitemap-lastmod.json — 키가 경로). 못 받았으면 null
 * @param {{ slug: string, data: Record<string, any> }[]} blogFiles 이번 커밋의 src/content/blog
 * @returns {{ slug: string, title: string, url: string }[] | null} null = 확인 못함
 */
export function unreflectedPosts(liveRecord, blogFiles) {
  if (!liveRecord || typeof liveRecord !== 'object') return null;
  return blogFiles
    .filter(({ slug, data }) => data?.published !== false && !(blogPath(slug) in liveRecord))
    .map(({ slug, data }) => ({ slug, title: String(data?.title_ko || data?.title || slug), url: koPostUrl(slug) }));
}

/**
 * 이번 배포로 처음 실리는 새 블로그 글 — 성공 알림용. 빌드가 남긴 dist/indexnow-targets.json(지난 배포 공개 기록과 비교한 결과)에서
 * '새 주소' 인 /blog/<slug>/ 만. 비교를 못 한 빌드(mode 'all' · 'error')는 null(판정 못함 — 알리지 않는다).
 * @param {{ mode?: string, urls?: string[], reasons?: Record<string, string> } | null} targets
 * @param {{ slug: string, data: Record<string, any> }[]} blogFiles
 * @returns {{ slug: string, title: string, url: string }[] | null}
 */
export function newlyPublishedPosts(targets, blogFiles) {
  if (!targets || targets.mode !== 'diff') return null;
  const bySlug = new Map(blogFiles.map((f) => [f.slug, f.data]));
  const out = [];
  for (const u of targets.urls ?? []) {
    if (targets.reasons?.[u] !== '새 주소') continue;
    const m = /^https?:\/\/[^/]+\/blog\/([a-z0-9][a-z0-9-]*)\/$/.exec(u);
    if (!m || out.some((p) => p.slug === m[1])) continue;
    const d = bySlug.get(m[1]);
    out.push({ slug: m[1], title: String(d?.title_ko || d?.title || m[1]), url: koPostUrl(m[1]) });
  }
  return out;
}

/** 커밋 한 줄. @param {{ sha?: string, subject?: string }} c */
const commitLine = (c) => `커밋: ${c.sha ? c.sha.slice(0, 7) : '(알 수 없음)'}${c.subject ? ` ${c.subject}` : ''}`;
const clip = (s) => (s.length > MESSAGE_MAX_CHARS ? s.slice(0, MESSAGE_MAX_CHARS - 1) + '…' : s);

/**
 * 실패 알림 문구.
 * @param {{ phase: string, step: string, code: number | null, tail: string, sha?: string, subject?: string, unreflected: { title: string, url: string }[] | null }} o
 */
export function failureMessage({ phase, step, code, tail, sha, subject, unreflected }) {
  const lines = [
    '❌ 사이트 빌드 실패',
    `단계: ${phase} · 검사: ${stepLabel(step)}${code != null ? ` (종료 코드 ${code})` : ''}`,
    commitLine({ sha, subject }),
  ];
  if (unreflected === null) lines.push('새 블로그 글 반영 여부: 확인 못함(지난 배포 기록을 받지 못했습니다)');
  else if (unreflected.length) {
    lines.push(`아래 새 블로그 글 ${unreflected.length}건은 사이트에 반영되지 않았습니다(지금 사이트는 이전 배포 그대로).`);
    for (const p of unreflected.slice(0, 10)) lines.push(`• ${p.title}\n  ${p.url}`);
    if (unreflected.length > 10) lines.push(`… 외 ${unreflected.length - 10}건`);
  }
  lines.push('Cloudflare Workers Builds 의 빌드 기록에서 전체 로그를 확인해 주세요.');
  const head = lines.join('\n');
  const room = MESSAGE_MAX_CHARS - head.length - 20;
  const t = tail && room > 200 ? (tail.length > room ? '…' + tail.slice(tail.length - room + 1) : tail) : '';
  return clip(t ? `${head}\n\n오류 마지막 줄:\n${t}` : head);
}

/**
 * 성공 알림 문구(새 글이 있을 때만 부른다).
 * @param {{ posts: { title: string, url: string }[], sha?: string, subject?: string }} o
 */
export function successMessage({ posts, sha, subject }) {
  const lines = [`✅ 사이트 반영 완료 — ${posts.length}건`, ...posts.slice(0, 20).map((p) => `• ${p.title}\n  ${p.url}`)];
  if (posts.length > 20) lines.push(`… 외 ${posts.length - 20}건`);
  lines.push(commitLine({ sha, subject }));
  return clip(lines.join('\n'));
}
