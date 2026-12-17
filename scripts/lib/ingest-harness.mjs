// scripts/lib/ingest-harness.mjs — LinkedIn 자동 게시 수신 API(src/pages/api/linkedin/ingest.ts)를 node 에서 실제로 돌리는 하네스.
//
// test-linkedin-ingest.mjs(흐름 테스트)와 test-auto-post-gates.mjs(자동 게시 글이 빌드·verify 를 깨지 않는지)가 같이 쓴다.
//   실제 ingest.ts 를 esbuild(빌드 도구에 이미 들어 있는 것)로 묶고, 바깥과 닿는 것만 가짜로 바꾼다:
//   cloudflare:workers(env) · 가상 모듈 2개(빌드 때 글 목록·번역 메모리 — 인자로 받는다) · D1(linkedin_posts 한 표) ·
//   요청 횟수 제한 · 구글챗 · fetch(LinkedIn 임베드·GitHub). 네트워크·비밀값 없이 돈다.
//   GitHub 가짜는 올린 파일 내용을 state.blobs(sha → 내용)에 남긴다 — 커밋될 블로그 JSON 을 그대로 꺼내 볼 수 있다.
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as L from '../../src/lib/linkedin-ingest.js';

// 가짜 D1 — linkedin_posts 한 표(이 API 가 쓰는 문장 4종만)
export function fakeD1(initial = []) {
  const rows = new Map(initial.map((r) => [r.urn, { slug: null, title: null, title_ko: null, attempts: 0, last_error: null, commit_sha: null, ...r }]));
  const log = [];
  const exec = (sql, a, mode) => {
    log.push(sql.trim().split(/\s+/).slice(0, 2).join(' '));
    if (/^SELECT urn, ts_ms/.test(sql.trim())) return { results: [...rows.values()].map((r) => ({ ...r })) };
    if (sql.includes("'processing'")) { // 처리 중 표시
      const [urn, ts, now, stale] = a; const r = rows.get(urn);
      if (!r) { rows.set(urn, { urn, ts_ms: ts, status: 'pending', slug: null, title: null, title_ko: null, attempts: 0, last_error: 'processing', updated_at: now }); return { urn }; }
      if (r.status === 'pending' && (r.last_error == null || !['processing', 'committing'].includes(r.last_error) || r.updated_at < stale)) { r.last_error = 'processing'; r.updated_at = now; return { urn }; }
      return null;
    }
    if (/^UPDATE linkedin_posts SET slug/.test(sql.trim())) { // 커밋 직전 표시
      if (globalThis.__li.failMark) throw new Error('D1 down');
      const [urn, slug, title, title_ko, now] = a; const r = rows.get(urn);
      if (r) Object.assign(r, { slug, title, title_ko, last_error: 'committing', updated_at: now });
      return null;
    }
    if (sql.includes('RETURNING attempts, status')) { // 실패 기록
      const [urn, ts, status, inc, err, now, max] = a; const r = rows.get(urn);
      if (!r) { const n = { urn, ts_ms: ts, status, attempts: inc, last_error: err, updated_at: now }; rows.set(urn, n); return { attempts: n.attempts, status: n.status }; }
      r.attempts += inc; r.status = status === 'failed' || r.attempts >= max ? 'failed' : 'pending'; r.last_error = err; r.updated_at = now;
      return { attempts: r.attempts, status: r.status };
    }
    if (sql.includes("'published'")) { // 게시 기록
      if (globalThis.__li.failPublish > 0) { globalThis.__li.failPublish--; throw new Error('D1 down'); }
      const [urn, ts, slug, title, title_ko, sha, now] = a; const r = rows.get(urn) ?? { urn, ts_ms: ts, attempts: 0 };
      Object.assign(r, { status: 'published', slug, title, title_ko, commit_sha: sha ?? r.commit_sha ?? null, last_error: null, updated_at: now }); rows.set(urn, r);
      return null;
    }
    throw new Error('unexpected SQL ' + sql.slice(0, 40));
  };
  const stmt = (sql, a = []) => ({ bind: (...b) => stmt(sql, b), all: async () => exec(sql, a, 'all'), first: async () => exec(sql, a, 'first'), run: async () => { exec(sql, a, 'run'); return {}; } });
  return { prepare: (sql) => stmt(sql), rows, log };
}

export const KEY = 'k'.repeat(40);
export const idAt = (iso, low = 1n) => String((BigInt(Date.parse(iso)) << 22n) | low);
export const post = (iso, text, extra = {}) => ({ id: `urn:li:share:${idAt(iso)}`, author: L.ORG_URN, commentary: text, visibility: 'PUBLIC', lifecycleState: 'PUBLISHED', ...extra });
export const embedHtml = (text) => `<html><head><title>VanaM Inc. on LinkedIn</title></head><body><a>VanaM Inc.</a><p>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')}</p></body></html>`;

export const aiGood = (title_en, title_ko, translation) => () => ({ output: [{ type: 'message', content: [{ type: 'output_text', text: '```json\n' + JSON.stringify({ title_en, title_ko, translation }) + '\n```' }] }] });

/**
 * 수신 API 를 묶어 실행기를 돌려준다.
 * @param {{ blogRows: object[], tmRows: object[] }} p 빌드 때 글 목록(virtual:vanam-blog-index) · 번역 메모리(virtual:vanam-translation-memory)
 */
export async function loadIngest({ blogRows, tmRows }) {
  const STUBS = [
    [/^cloudflare:workers$/, `export const env = new Proxy({}, { get: (_, k) => globalThis.__li.env[k] });`],
    [/^virtual:vanam-blog-index$/, `export default ${JSON.stringify(blogRows)};`],
    [/^virtual:vanam-translation-memory$/, `export default ${JSON.stringify(tmRows)};`],
    [/\/lib\/db$/, `export async function db() { return globalThis.__li.db; }`],
    [/\/lib\/rate-limit$/, `export async function rateLimit(db, bucket) { globalThis.__li.buckets.push(bucket); return globalThis.__li.rl; }
      export async function rateRefund(db, bucket) { globalThis.__li.refunds.push(bucket); }
      export function tooMany(s) { return new Response(JSON.stringify({ ok: false, error: 'rate_limited' }), { status: 429 }); }`],
    [/\/lib\/chat-send$/, `export async function sendChat(text, opts) { globalThis.__li.chats.push({ text, ...opts }); return globalThis.__li.chatResult; }`],
  ];
  const dir = mkdtempSync(join(tmpdir(), 'li-ingest-'));
  let API;
  try {
    const out = join(dir, 'm.mjs');
    await build({
      stdin: { contents: `export { POST, ALL } from ${JSON.stringify(resolve('src/pages/api/linkedin/ingest.ts'))};`, resolveDir: process.cwd(), loader: 'ts' },
      bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
      plugins: [{
        name: 'stubs',
        setup(b) {
          b.onResolve({ filter: /.*/ }, (a) => {
            const hit = STUBS.findIndex(([re]) => re.test(a.path));
            return hit >= 0 ? { path: String(hit), namespace: 'stub' } : undefined;
          });
          b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: STUBS[Number(a.path)][1], loader: 'js' }));
        },
      }],
    });
    API = await import(pathToFileURL(out).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  /**
   * 한 번 돌린다. o.embed(urn) → { status, html } | 'throw' · o.ai(callIndex, input) → 응답 | Error · o.gh(method, path, body, n) → 응답 덮기
   */
  async function run({ body, key = KEY, method = 'POST', dry = false, env = {}, d = fakeD1(), embed, ai, gh = () => null, rl = { ok: true, remaining: 1, retryAfterSec: 0 }, headerKey = KEY, rawBody, chatResult = { sent: true, reason: 'ok' }, failPublish = 0, failMark = false } = {}) {
    const state = { env: { LINKEDIN_INGEST_KEY: key, GITHUB_BLOG_TOKEN: 'ghtoken', ...env }, db: d, chats: [], buckets: [], refunds: [], rl, aiCalls: [], ghCalls: [], embedCalls: [], blobs: new Map(), chatResult, failPublish, failMark };
    if (state.env.AI === undefined) state.env.AI = { run: async (model, input) => { state.aiCalls.push({ model, input }); const r = ai ? ai(state.aiCalls.length - 1, input) : null; if (r instanceof Error) throw r; return r; } };
    globalThis.__li = state;
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith('https://www.linkedin.com/embed/')) {
        state.embedCalls.push(u);
        const e = embed ? embed(u) : { status: 200, html: '' };
        if (e === 'throw') { const err = new Error('t'); err.name = 'TimeoutError'; throw err; }
        // Response 는 200~599 만 받는다 — LinkedIn 의 999 는 비슷한 모양의 객체로 흉내 낸다
        if (e.status < 200 || e.status > 599) return { status: e.status, ok: false, url: u, body: null, text: async () => '' };
        const res = new Response(e.html ?? '', { status: e.status });
        Object.defineProperty(res, 'url', { value: e.finalUrl ?? u });
        return res;
      }
      if (u.startsWith('https://api.github.com/')) {
        const m = (init.method ?? 'GET').toUpperCase(); const path = u.replace('https://api.github.com/repos/LeeJunHeon/vanam-website', '');
        const b = init.body ? JSON.parse(init.body) : undefined;
        state.ghCalls.push({ m, path, b, auth: init.headers?.Authorization, ua: init.headers?.['User-Agent'] });
        const o = gh(m, path, b, state.ghCalls.filter((c) => c.m === m && c.path === path).length);
        if (o === 'throw') { const err = new Error('t'); err.name = 'TimeoutError'; throw err; }
        if (o) return new Response(JSON.stringify(o.body ?? {}), { status: o.status });
        if (m === 'GET' && path.startsWith('/contents/')) return new Response('{}', { status: 404 });
        if (m === 'POST' && path === '/git/blobs') { const sha = `blob${state.ghCalls.length}`; state.blobs.set(sha, b.content); return new Response(JSON.stringify({ sha }), { status: 201 }); }
        if (m === 'GET' && path === '/git/ref/heads/main') return new Response(JSON.stringify({ object: { sha: 'head1' } }), { status: 200 });
        if (m === 'GET' && path.startsWith('/git/commits/')) return new Response(JSON.stringify({ tree: { sha: 'tree0' } }), { status: 200 });
        if (m === 'POST' && path === '/git/trees') return new Response(JSON.stringify({ sha: 'tree1' }), { status: 201 });
        if (m === 'POST' && path === '/git/commits') return new Response(JSON.stringify({ sha: 'commit1' }), { status: 201 });
        if (m === 'PATCH' && path === '/git/refs/heads/main') return new Response(JSON.stringify({ object: { sha: b.sha } }), { status: 200 });
        return new Response('{}', { status: 500 });
      }
      throw new Error('unexpected fetch ' + u);
    };
    const headers = { 'Content-Type': 'application/json', ...(headerKey != null ? { 'X-Ingest-Key': headerKey } : {}) };
    const req = new Request(`https://vanam.co.kr/api/linkedin/ingest${dry ? '?dry=1' : ''}`, { method, headers, body: method === 'POST' ? (rawBody ?? JSON.stringify(body ?? { posts: [] })) : undefined });
    const res = method === 'POST' ? await API.POST({ request: req }) : await API.ALL({ request: req });
    let out = null; try { out = await res.json(); } catch { /* 빈 응답 */ }
    return { status: res.status, out, state, d };
  }
  return { API, run };
}

/** run 결과에서 커밋된 파일(경로 → 내용)을 꺼낸다(GitHub 가짜의 트리·blob 기록). */
export function committedFiles(result) {
  const tree = result.state.ghCalls.find((c) => c.m === 'POST' && c.path === '/git/trees')?.b?.tree ?? [];
  return tree.map((t) => ({ path: t.path, content: result.state.blobs.get(t.sha) }));
}
