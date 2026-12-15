// scripts/test-admin-auth.mjs — 관리자 세션 서명 키(src/lib/admin-auth.ts) 테스트
//
//   ① pickSigningKey(순수 함수): 없음 · 15자 → null / 16자 · 44자 → 그 값
//   ② 실제 admin-auth.ts 를 esbuild 로 묶어(cloudflare:workers 는 가짜 env) 돌린다.
//      SESSION_SECRET 없음·15자 → 미설정(adminConfigured false) · 쿠키 발급 거부 · 세션 검증 거부
//        · ADMIN_PASSWORD 로 서명한 쿠키(예전 폴백)도 거부 · console.error 한 줄(값·길이 없음)
//      16자·44자 → 발급·검증 정상 · 쿠키 형식과 서명(HMAC-SHA256, base64url)이 예전과 같다 · 위조 거부
//   ③ adminAuthState: 비밀번호 없음 → no_password · 키 없음·15자 → no_signing_key · 정상 → ok (adminConfigured 와 일치)
// 네트워크 없이 돈다. 가짜 값만 쓰고, 값·길이는 화면에 찍지 않는다.
import { build } from 'esbuild';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

let total = 0, failed = 0;
function eq(label, got, want) {
  total++;
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failed++;
    console.error(`  ✗ ${label}\n      기대: ${JSON.stringify(want)}\n      실제: ${JSON.stringify(got)}`);
  }
}

const dir = mkdtempSync(join(tmpdir(), 'admin-auth-'));
let M;
try {
  const out = join(dir, 'm.mjs');
  await build({
    entryPoints: [resolve('src/lib/admin-auth.ts')], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
    plugins: [{
      name: 'cf',
      setup(b) {
        b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: 'cf', namespace: 'cf' }));
        b.onLoad({ filter: /.*/, namespace: 'cf' }, () => ({ contents: 'export const env = globalThis.__aaEnv;', loader: 'js' }));
      },
    }],
  });
  globalThis.__aaEnv = {};
  M = await import(pathToFileURL(out).href);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// 가짜 값(운영 값과 무관)
const PW = 'fake-admin-password-0000';           // 16자 이상
const S15 = 'x'.repeat(15);
const S16 = 'y'.repeat(16);
const S44 = 'Zm9vYmFyYmF6cXV4ZmFrZWZha2VmYWtlZmFrZWZha2U='; // 44자(base64 모양)

// ── ① 순수 함수 ────────────────────────────────────────────────────────────────
eq('pickSigningKey: 없음 → null', M.pickSigningKey(''), null);
eq('pickSigningKey: 15자 → null', M.pickSigningKey(S15), null);
eq('pickSigningKey: 16자 → 그 값', M.pickSigningKey(S16) === S16, true);
eq('pickSigningKey: 44자 → 그 값', M.pickSigningKey(S44) === S44, true);
eq('최소 길이 16', M.MIN_SESSION_SECRET, 16);

// ── ② 런타임 ──────────────────────────────────────────────────────────────────
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const cookieFor = (key, exp) => `vanam_admin=${exp}.${b64url(createHmac('sha256', key).update(exp).digest())}`;
const reqWith = (cookie) => new Request('https://vanam.co.kr/admin', { headers: { cookie } });
const setEnv = (e) => { for (const k of Object.keys(globalThis.__aaEnv)) delete globalThis.__aaEnv[k]; Object.assign(globalThis.__aaEnv, e); };
async function captureErrors(fn) {
  const { error, warn } = console; const logs = [];
  console.error = console.warn = (...a) => logs.push(a.map(String).join(' '));
  try { const r = await fn(); return { r, logs }; } finally { Object.assign(console, { error, warn }); }
}
const future = String(Date.now() + 60 * 60 * 1000);

for (const [label, ss] of [['없음', undefined], ['15자', S15]]) {
  setEnv(ss === undefined ? { ADMIN_PASSWORD: PW } : { ADMIN_PASSWORD: PW, SESSION_SECRET: ss });
  const { r, logs } = await captureErrors(async () => {
    const configured = M.adminConfigured();
    let issued = 'issued';
    try { await M.makeSessionCookie(); } catch { issued = 'refused'; }
    const fallbackForged = await M.isAdmin(reqWith(cookieFor(PW, future)));   // 예전 폴백 키로 서명한 쿠키
    const shortKeyForged = ss ? await M.isAdmin(reqWith(cookieFor(ss, future))) : false;
    return { configured, issued, fallbackForged, shortKeyForged };
  });
  eq(`SESSION_SECRET ${label}: 미설정 · 발급 거부 · ADMIN_PASSWORD 서명 쿠키 거부 · 짧은 키 서명 쿠키 거부`,
    r, { configured: false, issued: 'refused', fallbackForged: false, shortKeyForged: false });
  const bad = logs.filter((l) => l.includes(PW) || (ss && l.includes(ss)) || /\d+\s*자|length|길이/.test(l));
  eq(`SESSION_SECRET ${label}: 로그는 "SESSION_SECRET 미설정 또는 너무 짧음" 뿐 · 값·길이 없음`,
    [logs.length > 0, logs.every((l) => l === '[admin-auth] SESSION_SECRET 미설정 또는 너무 짧음'), bad.length], [true, true, 0]);
}

for (const [label, ss] of [['16자', S16], ['44자', S44]]) {
  setEnv({ ADMIN_PASSWORD: PW, SESSION_SECRET: ss });
  const { r, logs } = await captureErrors(async () => {
    const configured = M.adminConfigured();
    const set = await M.makeSessionCookie();
    const m = set.match(/^vanam_admin=(\d+)\.([A-Za-z0-9_-]+); Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200$/);
    const [exp, sig] = m ? [m[1], m[2]] : ['', ''];
    const sameAlgo = !!m && sig === b64url(createHmac('sha256', ss).update(exp).digest());
    const ok = await M.isAdmin(reqWith(`other=1; vanam_admin=${exp}.${sig}`));
    const pwSigned = await M.isAdmin(reqWith(cookieFor(PW, future)));
    const tampered = await M.isAdmin(reqWith(`vanam_admin=${Number(exp) + 1}.${sig}`));
    const expired = await M.isAdmin(reqWith(cookieFor(ss, String(Date.now() - 1000))));
    return { configured, format: !!m, sameAlgo, ok, pwSigned, tampered, expired };
  });
  eq(`SESSION_SECRET ${label}: 설정됨 · 쿠키 형식 그대로 · HMAC-SHA256(SESSION_SECRET) · 검증 통과 · ADMIN_PASSWORD 서명·위조·만료 거부`,
    r, { configured: true, format: true, sameAlgo: true, ok: true, pwSigned: false, tampered: false, expired: false });
  eq(`SESSION_SECRET ${label}: 오류 로그 없음`, logs.length, 0);
}

// 설정 상태(adminAuthState) — 무엇이 빠졌는지만 돌려준다 · adminConfigured() 와 같은 결과
for (const [label, env, want] of [
  ['비밀번호 없음', { SESSION_SECRET: S44 }, 'no_password'],
  ['비밀번호 없음 + 키 없음 → 비밀번호부터', {}, 'no_password'],
  ['키 없음', { ADMIN_PASSWORD: PW }, 'no_signing_key'],
  ['키 15자', { ADMIN_PASSWORD: PW, SESSION_SECRET: S15 }, 'no_signing_key'],
  ['정상(키 44자)', { ADMIN_PASSWORD: PW, SESSION_SECRET: S44 }, 'ok'],
]) {
  setEnv(env);
  const { r } = await captureErrors(() => [M.adminAuthState(), M.adminConfigured()]);
  eq(`adminAuthState ${label} → ${want} · adminConfigured ${want === 'ok'}`, r, [want, want === 'ok']);
}

// 비밀번호가 짧으면(16자 미만) 서명 키와 상관없이 미설정 — 예전과 같다
setEnv({ ADMIN_PASSWORD: 'short', SESSION_SECRET: S44 });
eq('ADMIN_PASSWORD 16자 미만 → 미설정(예전과 같음)', M.adminConfigured(), false);

if (failed) {
  console.error(`\n관리자 세션 서명 키 테스트 실패 — ${failed}/${total}건.`);
  process.exit(1);
}
console.log(`✓ 관리자 세션 서명 키(admin-auth) — ${total}건 통과 · SESSION_SECRET 만 사용 · 없음/15자 거부 · 16자/44자 정상 · 쿠키 형식·HMAC 그대로`);
