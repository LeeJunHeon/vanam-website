// scripts/test-ci-notify.mjs — Cloudflare 빌드 결과 구글챗 알림(scripts/ci-run.mjs · lib/ci-run-core.mjs · lib/ci-notify-lib.mjs) 테스트.
//
//   ① 판정: main 의 Cloudflare 빌드 + 빌드 변수가 있을 때만(환경값 주입 — 실제로 main 빌드를 하지 않는다)
//   ② 단계 나누기 · 오류 꼬리 글(줄 수·길이·색 코드·비밀값 지움)
//   ③ 새 글 판정: 실패 알림(지난 배포에 없는 글) · 성공 알림(공개 기록 비교의 '새 주소' — 커밋 메시지와 무관)
//   ④ 문구(성공·실패) · 요청 모양: 스레드 정보 없음(본문은 text 하나 · 주소는 웹훅 그대로 — 답장으로 묶지 않는다)
//   ⑤ 실행 규칙(가짜 프로세스): 순서 · 첫 실패에서 멈춤 · 종료 코드 그대로 · 알림 실패·예외가 결과를 바꾸지 않음 · 성공 알림 조건
//   ⑥ 실제 프로세스: verify 가 package.json "verify:steps" 의 목록을 그대로 돌린다 · npm 의 && 와 같은 순서·중단·종료 코드 ·
//      알림 켜진 환경에서 모의 웹훅(127.0.0.1)으로 1건 · 단계 명령은 웹훅 변수를 못 본다 · 로그에 값 없음
// 네트워크 밖으로 나가지 않는다(모의 서버·파일만). 실제 웹훅으로 보내지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as N from './lib/ci-notify-lib.mjs';
import { runPhase } from './lib/ci-run-core.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
let total = 0, failed = 0;
function eq(label, got, want) {
  total++;
  if (JSON.stringify(got) !== JSON.stringify(want)) { failed++; console.error(`  ✗ ${label}\n      기대: ${JSON.stringify(want)}\n      실제: ${JSON.stringify(got)}`); }
}
const ok = (label, cond, detail) => eq(label + (detail && !cond ? ` — ${detail}` : ''), !!cond, true);
const HOOK = 'https://example.invalid/v1/spaces/AAA/messages?key=KEYVALUE123&token=TOKENVALUE456';

// ── ① 판정 ──
{
  const D = (env) => N.notifyDecision(env).enabled;
  eq('판정: 로컬 · 다른 브랜치 · 브랜치 없음 · 변수 없음 · 빈 값 → 안 보냄 / main + 변수 → 보냄', [
    D({ CI_CHAT_WEBHOOK: HOOK }),
    D({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'verify-sim', CI_CHAT_WEBHOOK: HOOK }),
    D({ WORKERS_CI: '1', CI_CHAT_WEBHOOK: HOOK }),
    D({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main' }),
    D({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main', CI_CHAT_WEBHOOK: '  ""  ' }),
    D({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main', CI_CHAT_WEBHOOK: HOOK }),
  ], [false, false, false, false, false, true]);
  ok('판정: 이유 문구에 값이 없다', !JSON.stringify(N.notifyDecision({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main', CI_CHAT_WEBHOOK: HOOK })).includes('KEYVALUE'));
  eq('웹훅 값 정리(따옴표·공백)', N.cleanWebhook(` "${HOOK}"\n`), HOOK);
}

// ── ② 단계 나누기 · 꼬리 글 ──
{
  eq('단계: && 로 나눔 · 따옴표 안 && 는 한 단계', N.splitSteps(`node a.mjs && node -e "x && y" && node b.mjs`), ['node a.mjs', 'node -e "x && y"', 'node b.mjs']);
  const errs = ['a || b', 'a ; b', 'a "x', 'a && && b', ''].map((c) => { try { N.splitSteps(c); return 'ok'; } catch { return 'err'; } });
  eq('단계: || · ; · 따옴표 짝 · 빈 단계 · 빈 값은 오류(다르게 나눠 돌리지 않게)', errs, ['err', 'err', 'err', 'err', 'err']);
  eq('검사 이름', [N.stepLabel('node scripts/test-x.mjs --a'), N.stepLabel('astro build'), N.stepLabel('node -e "x"')], ['scripts/test-x.mjs', 'astro build', 'node -e "x"']);
  const out = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n') + '\n\n';
  eq('꼬리: 마지막 20줄(빈 줄 제외)', N.errorTail(out).split('\n'), Array.from({ length: 20 }, (_, i) => `line ${i + 21}`));
  const long = N.errorTail('x'.repeat(5000));
  ok('꼬리: 1,500자 상한(앞을 자르고 … 표시)', long.length === 1500 && long.startsWith('…'));
  eq('꼬리: 색 코드 제거', N.errorTail('\u001b[31m✗ 실패\u001b[39m'), '✗ 실패');
  const leak = N.errorTail(`posting to ${HOOK}\nraw KEYVALUE123 here\nhttps://chat.${'googleapis'}.com/v1/spaces/X/messages?key=a&token=b`, { secrets: [HOOK, 'KEYVALUE123'] });
  ok('꼬리: 웹훅 값·구글챗 주소·key=/token= 지움', !/KEYVALUE|TOKENVALUE|example\.invalid|googleapis/.test(leak) && leak.includes('[비밀값]'), leak);
  const parts = N.webhookSecrets(HOOK);
  ok('웹훅 조각: 주소 전체 · 쿼리 없는 주소 · key · token 값', [HOOK, HOOK.split('?')[0], 'KEYVALUE123', 'TOKENVALUE456'].every((x) => parts.includes(x)) && N.errorTail(`x TOKENVALUE456 y`, { secrets: parts }) === 'x [비밀값] y');
  const envS = N.envSecrets({ CLOUDFLARE_API_TOKEN: 'cfapitokenvalue123', GITHUB_BLOG_TOKEN: 'ghp_abcdefgh123', PATH: '/usr/bin:/bin:/usr/local/bin', SHORT_KEY: 'abc', WORKERS_CI_BRANCH: 'main' });
  eq('환경 비밀값: 이름이 비밀값 같은 변수의 8자 이상 값만(PATH·짧은 값 제외)', envS.sort(), ['cfapitokenvalue123', 'ghp_abcdefgh123']);
  const pat = N.errorTail(`token cfut_${'a'.repeat(44)} and GOCSPX-${'b'.repeat(20)} and cfapitokenvalue123`, { secrets: envS });
  ok('꼬리: 환경 비밀값 · Google·Cloudflare 비밀값 모양도 지움', !/cfut_a|GOCSPX-b|cfapitokenvalue123/.test(pat), pat);
  const tb = N.tailBuffer(10); tb.push('0123456789'); tb.push('abc');
  eq('꼬리 버퍼: 끝부분만', tb.text(), '3456789abc');
}

// ── ③ 새 글 판정 ──
const blog = [
  { slug: 'old-post', data: { title: 'Old', title_ko: '옛 글' } },
  { slug: 'auto-a', data: { title: 'Auto A', title_ko: '자동 A' } },
  { slug: 'auto-b', data: { title: 'Auto B' } },
  { slug: 'draft-x', data: { title: 'Draft', published: false } },
];
{
  const live = { '/blog/old-post/': {}, '/ko/blog/old-post/': {}, '/news/': {} };
  eq('실패 알림 대상: 지난 배포에 없는 글(초안 제외) · 한국어 제목 · KO 주소', N.unreflectedPosts(live, blog), [
    { slug: 'auto-a', title: '자동 A', url: 'https://vanam.co.kr/ko/blog/auto-a/' },
    { slug: 'auto-b', title: 'Auto B', url: 'https://vanam.co.kr/ko/blog/auto-b/' },
  ]);
  eq('실패 알림 대상: 지난 배포 기록 없음 → 확인 못함(null)', N.unreflectedPosts(null, blog), null);
  const u = (p) => `https://vanam.co.kr${p}`;
  const targets = { mode: 'diff', urls: [u('/blog/auto-a/'), u('/ko/blog/auto-a/'), u('/blog/old-post/'), u('/news/'), u('/blog/auto-b/')], reasons: { [u('/blog/auto-a/')]: '새 주소', [u('/ko/blog/auto-a/')]: '새 주소', [u('/blog/old-post/')]: '본문(<main>) 바뀜', [u('/news/')]: '본문(<main>) 바뀜', [u('/blog/auto-b/')]: '새 주소' } };
  eq('성공 알림 대상: 공개 기록 비교의 새 블로그 주소만(EN·KO 한 번) · 바뀐 글·목록 제외', N.newlyPublishedPosts(targets, blog).map((p) => p.slug), ['auto-a', 'auto-b']);
  eq('성공 알림 대상: 새 글 없는 배포 → 빈 목록', N.newlyPublishedPosts({ mode: 'diff', urls: [u('/news/')], reasons: { [u('/news/')]: '본문(<main>) 바뀜' } }, blog), []);
  eq('성공 알림 대상: 비교 못 한 빌드(all · error · 파일 없음) → 판정 못함', [N.newlyPublishedPosts({ mode: 'all', urls: [u('/blog/auto-a/')], reasons: {} }, blog), N.newlyPublishedPosts({ mode: 'error' }, blog), N.newlyPublishedPosts(null, blog)], [null, null, null]);
  // 자동 게시 커밋의 빌드가 실패하고 다음 커밋(사람의 수정)에서 함께 배포 — 지난 배포 기록에 그 글이 없으니 '새 주소' 로 잡힌다(커밋 메시지와 무관)
  eq('성공 알림 대상: 실패한 자동 게시 커밋의 글이 다음 커밋에서 배포돼도 잡힌다', N.newlyPublishedPosts({ mode: 'diff', urls: [u('/blog/auto-a/')], reasons: { [u('/blog/auto-a/')]: '새 주소' } }, blog).map((p) => p.title), ['자동 A']);
}

// ── ④ 문구 · 스레드 ──
{
  const f = N.failureMessage({ phase: 'verify', step: 'node scripts/test-linkedin-ingest.mjs', code: 1, tail: '✗ 기존 목록: linkedin 번호가 있는 글 52편', sha: '2dc5007aaaaaaaa', subject: 'blog(auto): LinkedIn 글 3건 자동 게시', unreflected: [{ title: '반암 새 웹사이트', url: 'https://vanam.co.kr/ko/blog/new-vanam-website-launch/' }] });
  eq('실패 문구', f, [
    '❌ 사이트 빌드 실패',
    '단계: verify · 검사: scripts/test-linkedin-ingest.mjs (종료 코드 1)',
    '커밋: 2dc5007 blog(auto): LinkedIn 글 3건 자동 게시',
    '아래 새 블로그 글 1건은 사이트에 반영되지 않았습니다(지금 사이트는 이전 배포 그대로).',
    '• 반암 새 웹사이트\n  https://vanam.co.kr/ko/blog/new-vanam-website-launch/',
    'Cloudflare Workers Builds 의 빌드 기록에서 전체 로그를 확인해 주세요.',
    '',
    '오류 마지막 줄:',
    '✗ 기존 목록: linkedin 번호가 있는 글 52편',
  ].join('\n'));
  ok('실패 문구: 새 글 없으면 반영 문장 없음 · 확인 못함이면 그렇게', !N.failureMessage({ phase: 'build', step: 'astro build', code: 1, tail: 'x', unreflected: [] }).includes('반영되지') && N.failureMessage({ phase: 'deploy', step: 'wrangler deploy', code: 1, tail: '', unreflected: null }).includes('확인 못함'));
  ok('실패 문구: 아주 긴 꼬리 글도 3,800자 안', N.failureMessage({ phase: 'verify', step: 'node x.mjs', code: 1, tail: 'y'.repeat(9000), unreflected: Array.from({ length: 30 }, (_, i) => ({ title: 't'.repeat(100) + i, url: 'https://vanam.co.kr/ko/blog/x/' })) }).length <= N.MESSAGE_MAX_CHARS);
  eq('성공 문구', N.successMessage({ posts: [{ title: '자동 A', url: 'https://vanam.co.kr/ko/blog/auto-a/' }, { title: 'Auto B', url: 'https://vanam.co.kr/ko/blog/auto-b/' }], sha: '845a4fe0000', subject: 'fix: x' }),
    '✅ 사이트 반영 완료 — 2건\n• 자동 A\n  https://vanam.co.kr/ko/blog/auto-a/\n• Auto B\n  https://vanam.co.kr/ko/blog/auto-b/\n커밋: 845a4fe fix: x');
  // 스레드 정보가 어디에도 없다 — 저장소의 알림 코드(Worker · 빌드)에 스레드 키·답장 옵션 글자가 없다
  const files = ['src/lib/chat-send.ts', 'src/lib/chat-channel.js', 'src/pages/api/linkedin/ingest.ts', 'scripts/ci-run.mjs', 'scripts/lib/ci-run-core.mjs', 'scripts/lib/ci-notify-lib.mjs'];
  const hits = files.filter((f) => /threadKey|messageReplyOption|REPLY_MESSAGE/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  eq('스레드 없음: Worker·빌드 알림 코드에 threadKey · messageReplyOption 없음', hits, []);
  ok('스레드 없음: Worker 전송 본문은 { text } 하나', /body: JSON\.stringify\(\{ text \}\)/.test(fs.readFileSync(path.join(ROOT, 'src/lib/chat-send.ts'), 'utf8')));
}

// ── ⑤ 실행 규칙(가짜) ──
const MAIN = { WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main', CI_CHAT_WEBHOOK: HOOK };
function fakeDeps(o = {}) {
  const calls = { steps: [], posts: [], logs: [], capture: [] };
  const deps = {
    runStep: async (cmd, { capture }) => { calls.steps.push(cmd); calls.capture.push(capture); return { code: o.codes && cmd in o.codes ? o.codes[cmd] : 0, output: `out of ${cmd}\n${o.leak ?? ''}` }; },
    post: async (url, body) => { calls.posts.push({ url, body: JSON.parse(body) }); if (o.postThrows) throw Object.assign(new Error('boom'), { name: 'TypeError' }); return o.postResult ?? { ok: true, status: 200 }; },
    commit: () => ({ sha: 'abcdef0123456789', subject: '제목' }),
    blogFiles: () => blog,
    liveRecord: async () => (o.liveThrows ? Promise.reject(new Error('x')) : { '/blog/old-post/': {} }),
    targets: () => o.targets ?? null,
    waitLive: async () => o.live ?? true,
    log: (s) => calls.logs.push(s),
  };
  return { deps, calls };
}
{
  const steps = ['s1', 's2', 's3'];
  let f = fakeDeps({ codes: { s2: 3 } });
  let r = await runPhase({ phase: 'verify', steps, env: {}, deps: f.deps });
  eq('로컬: 순서대로 · 첫 실패에서 멈춤 · 종료 코드 그대로 · 출력 그대로(가로채지 않음) · 알림 없음', [f.calls.steps, r.code, f.calls.capture, f.calls.posts.length], [['s1', 's2'], 3, [false, false], 0]);
  f = fakeDeps(); r = await runPhase({ phase: 'verify', steps, env: { ...MAIN, WORKERS_CI_BRANCH: 'verify-sim' }, deps: f.deps });
  eq('다른 브랜치: 전부 돌고 0 · 알림 없음', [f.calls.steps.length, r.code, f.calls.posts.length], [3, 0, 0]);
  f = fakeDeps({ codes: { s2: null } }); r = await runPhase({ phase: 'build', steps, env: {}, deps: f.deps });
  eq('신호로 죽은 단계 → 1', r.code, 1);

  f = fakeDeps({ codes: { s2: 2 }, leak: `${HOOK} KEYVALUE123` });
  r = await runPhase({ phase: 'verify', steps, env: MAIN, deps: f.deps });
  const p = f.calls.posts[0];
  eq('main 실패: 멈춤 · 종료 코드 그대로 · 알림 1건(스레드 없음 · 실패 문구 · 반영 안 된 글)', [f.calls.steps, r.code, f.calls.posts.length, [p?.url === HOOK, Object.keys(p?.body ?? {})], p?.body.text.split('\n')[0], p?.body.text.includes('검사: s2 (종료 코드 2)'), p?.body.text.includes('자동 A'), r.notified], [['s1', 's2'], 2, 1, [true, ['text']], '❌ 사이트 빌드 실패', true, true, 'failure']);
  ok('main 실패: 알림 본문·로그에 웹훅 값 없음', !/KEYVALUE|TOKENVALUE/.test(p?.body.text ?? '') && !f.calls.logs.some((l) => /KEYVALUE|TOKENVALUE|example\.invalid/.test(l)), p?.body.text);
  for (const [name, o] of [['웹훅 HTTP 500', { postResult: { ok: false, status: 500 } }], ['전송 예외', { postThrows: true }], ['지난 배포 기록 오류', { liveThrows: true }]]) {
    f = fakeDeps({ codes: { s1: 4 }, ...o }); r = await runPhase({ phase: 'deploy', steps, env: MAIN, deps: f.deps });
    eq(`main 실패 + ${name}: 종료 코드는 그대로(4)`, r.code, 4);
  }
  f = fakeDeps({ codes: { s3: 1 }, liveThrows: true }); await runPhase({ phase: 'verify', steps, env: MAIN, deps: f.deps });
  ok('main 실패 + 지난 배포 기록 못 받음 → "확인 못함" 문장', f.calls.posts[0]?.body.text.includes('확인 못함'));

  const u = (x) => `https://vanam.co.kr${x}`;
  const withNew = { mode: 'diff', urls: [u('/blog/auto-a/')], reasons: { [u('/blog/auto-a/')]: '새 주소' } };
  f = fakeDeps({ targets: withNew }); r = await runPhase({ phase: 'verify', steps, env: MAIN, deps: f.deps });
  eq('main 성공(verify 단계): 성공 알림은 배포 단계에서만', [r.code, f.calls.posts.length], [0, 0]);
  f = fakeDeps({ targets: withNew }); r = await runPhase({ phase: 'deploy', steps: ['wrangler deploy', 'node scripts/indexnow-submit.mjs'], env: MAIN, deps: f.deps });
  eq('main 배포 성공 + 새 글 + 라이브 확인 → "✅ 사이트 반영 완료 — 1건"', [r.code, f.calls.posts.length, f.calls.posts[0]?.body.text.split('\n')[0], [f.calls.posts[0]?.url === HOOK, Object.keys(f.calls.posts[0]?.body ?? {})], r.notified], [0, 1, '✅ 사이트 반영 완료 — 1건', [true, ['text']], 'success']);
  f = fakeDeps({ targets: withNew, live: false }); r = await runPhase({ phase: 'deploy', steps, env: MAIN, deps: f.deps });
  eq('main 배포 성공 + 새 글 + 라이브 확인 못함 → 알림 없음', [r.code, f.calls.posts.length], [0, 0]);
  f = fakeDeps({ targets: { mode: 'diff', urls: [], reasons: {} } }); r = await runPhase({ phase: 'deploy', steps, env: MAIN, deps: f.deps });
  eq('main 배포 성공 + 새 글 없음(일반 배포) → 알림 없음', [r.code, f.calls.posts.length], [0, 0]);
  f = fakeDeps({ targets: { mode: 'all' } }); r = await runPhase({ phase: 'deploy', steps, env: MAIN, deps: f.deps });
  eq('main 배포 성공 + 비교 못 한 빌드 → 알림 없음', [r.code, f.calls.posts.length], [0, 0]);
  f = fakeDeps({ targets: withNew, postThrows: true }); r = await runPhase({ phase: 'deploy', steps, env: MAIN, deps: f.deps });
  eq('main 배포 성공 + 전송 예외 → 종료 코드 0 그대로', r.code, 0);
}

// ── ⑥ 실제 프로세스 ──
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
{
  for (const ph of N.PHASES) eq(`package.json: "${ph}" = ci-run 실행기 · 목록은 "${ph}:steps" 한 곳`, pkg.scripts[ph], `node scripts/ci-run.mjs ${ph}`);
  const listed = JSON.parse(spawnSync(process.execPath, [path.join(ROOT, 'scripts/ci-run.mjs'), 'verify', '--list'], { encoding: 'utf8' }).stdout);
  eq('verify: 실행기가 돌릴 목록 = "verify:steps" 를 && 로 나눈 목록(같은 검사 · 같은 순서)', listed, pkg.scripts['verify:steps'].split(' && ').map((s) => s.trim()));
  ok('verify: 이 테스트도 목록에 들어 있다', listed.includes('node scripts/test-ci-notify.mjs'));
  const others = Object.entries(pkg.scripts).filter(([k, v]) => k !== 'verify:steps' && /scripts\/check-schema\.mjs/.test(v)).map(([k]) => k);
  eq('검사 목록은 한 곳에만(다른 스크립트에 같은 목록 없음)', others, []);
}
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'vanam-ci-run-'));
try {
  const order = path.join(T, 'order.log');
  const mark = (n, code = 0) => `node -e "require('fs').appendFileSync(process.argv[1], '${n}\\n'); process.exit(${code})" ${JSON.stringify(order)}`;
  const tmpPkg = path.join(T, 'package.json');
  const write = (verify) => fs.writeFileSync(tmpPkg, JSON.stringify({ scripts: { 'verify:steps': verify, 'deploy:steps': verify } }));
  const runCi = (phase, env) => new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'scripts/ci-run.mjs'), phase, '--package', tmpPkg], { env, cwd: ROOT });
    let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
    c.on('close', (code) => resolve({ code, out }));
  });
  const baseEnv = { ...process.env }; for (const k of ['WORKERS_CI', 'WORKERS_CI_BRANCH', 'CI_CHAT_WEBHOOK', 'WORKERS_CI_COMMIT_SHA']) delete baseEnv[k];
  const chain = [mark('a'), mark('b', 5), mark('c')].join(' && ');
  write(chain);
  const viaCi = await runCi('verify', baseEnv);
  const ciOrder = fs.readFileSync(order, 'utf8'); fs.rmSync(order);
  const viaSh = spawnSync('sh', ['-c', chain], { env: baseEnv });
  const shOrder = fs.readFileSync(order, 'utf8'); fs.rmSync(order);
  eq('실제 실행: ci-run = sh 의 && (순서 · 첫 실패에서 멈춤 · 종료 코드)', [ciOrder, viaCi.code], [shOrder, viaSh.status]);
  eq('실제 실행: a → b(5) 에서 멈춤', [ciOrder, viaCi.code], ['a\nb\n', 5]);
  write(`node -e "process.kill(process.pid, 'SIGTERM')"`);
  const sig = await runCi('verify', baseEnv);
  eq('실제 실행: 신호로 죽은 명령 → sh 와 같이 128+15', [sig.code, spawnSync('sh', ['-c', `node -e "process.kill(process.pid, 'SIGTERM')" && true`]).status], [143, 143]);

  // 알림 켜진 환경 — 모의 웹훅으로. 단계 명령은 웹훅 변수를 못 본다(본다면 종료 코드 9 로 실패시킨다)
  const got = [];
  const server = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { got.push({ url: req.url, body: JSON.parse(b) }); res.writeHead(200); res.end('{}'); }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const hook = `http://127.0.0.1:${server.address().port}/v1/spaces/T/messages?key=SECRETKEY987&token=SECRETTOKEN654`;
  const liveFile = path.join(T, 'live.json'); fs.writeFileSync(liveFile, '{}'); // 지난 배포 기록 — 네트워크 대신 파일(형식 오류라 "확인 못함")
  const env = { ...baseEnv, WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main', CI_CHAT_WEBHOOK: hook, WORKERS_CI_COMMIT_SHA: 'abcdef0123456789abcdef0123456789abcdef01', SITEMAP_LASTMOD_LIVE_URL: liveFile };
  write([`node -e "process.exit(process.env.CI_CHAT_WEBHOOK ? 9 : 0)"`, `node -e "console.log('SECRETKEY987 leaked?'); process.exit(7)"`].join(' && '));
  const r = await runCi('verify', env);
  server.close();
  eq('알림 켜짐: 종료 코드 그대로(7) · 단계는 웹훅 변수를 못 봄(9 아님) · 모의 웹훅 1건', [r.code, got.length], [7, 1]);
  ok('알림 켜짐: 스레드 정보 없음(본문 키는 text 하나 · 주소는 웹훅 그대로) · 실패 문구', JSON.stringify(Object.keys(got[0]?.body ?? {})) === '["text"]' && got[0]?.url === hook.slice(hook.indexOf('/v1/')) && got[0]?.body.text.startsWith('❌ 사이트 빌드 실패\n단계: verify'), JSON.stringify(got[0]));
  ok('알림 켜짐: 알림 본문에서 값 지움 · 실행기 로그에 웹훅 주소·키 없음', !/SECRETKEY987|SECRETTOKEN654/.test(got[0]?.body.text ?? '') && !/SECRETTOKEN654|127\.0\.0\.1:\d+\/v1/.test(r.out.replace('SECRETKEY987 leaked?', '')), r.out);
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}

if (failed) { console.error(`\n빌드 결과 알림 테스트 실패 — ${failed}/${total}건.`); process.exit(1); }
console.log(`✓ 빌드 결과 알림 — ${total}건 통과 (판정·단계·꼬리 글·새 글·문구·스레드 없음 · 실행 규칙 · 실제 프로세스·모의 웹훅)`);
