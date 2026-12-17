// scripts/ci-run.mjs — npm run build · verify · deploy 의 실행기. Cloudflare main 빌드면 결과를 구글챗으로 알린다.
//
//   사용: node scripts/ci-run.mjs <build|verify|deploy>   — package.json 의 "<단계>:steps" 명령(… && …)을 차례로 돌린다.
//         node scripts/ci-run.mjs <단계> --list            — 돌릴 명령 목록(JSON)만 출력(테스트용)
//         --package <file>                                — package.json 대신(테스트용)
//
//   검사 목록은 package.json 의 "verify:steps" 한 곳에만 있다(build:steps · deploy:steps 도 같다).
//   실행 규칙은 npm 의 && 와 같다: 순서대로 · 첫 실패에서 멈춤 · 그 종료 코드 그대로(scripts/test-ci-notify.mjs 가 실제 프로세스로 확인).
//   대시보드의 빌드 명령(npm run build && npm run verify)·배포 명령(npm run deploy)은 바꾸지 않아도 된다.
//
//   알림(main 의 Cloudflare 빌드 · 빌드 변수 CI_CHAT_WEBHOOK 있을 때만 — 판정·문구는 scripts/lib/ci-notify-lib.mjs):
//     실패 → "❌ 사이트 빌드 실패" · 배포 성공 + 새 블로그 글 → 라이브 확인 뒤 "✅ 사이트 반영 완료 — N건".
//   ⚠ CI_CHAT_WEBHOOK 은 이 프로세스만 읽고, 단계 명령(astro build · 검사 스크립트 · wrangler)의 환경에서는 뺀다 —
//     빌드 결과(dist)·검사 로그에 값이 들어갈 길을 처음부터 막는다. 값은 어디에도 출력하지 않는다.
//   ⚠ 알림이 실패해도(웹훅 오류·네트워크·예외) 종료 코드는 단계 결과 그대로다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { splitSteps, tailBuffer, CI_WEBHOOK_VAR, PHASES } from './lib/ci-notify-lib.mjs';
import { runPhase } from './lib/ci-run-core.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const argv = process.argv.slice(2);
const phase = argv[0];
const pi = argv.indexOf('--package');
const PKG = pi >= 0 ? path.resolve(argv[pi + 1]) : path.join(ROOT, 'package.json');

if (!PHASES.includes(phase)) { console.error(`ci-run: 단계는 ${PHASES.join(' · ')} 중 하나 — 받은 값 ${JSON.stringify(phase ?? '')}`); process.exit(2); }
const chain = JSON.parse(fs.readFileSync(PKG, 'utf8')).scripts?.[`${phase}:steps`];
let steps;
try { steps = splitSteps(chain); } catch (e) { console.error(`ci-run: package.json "${phase}:steps" — ${e.message}`); process.exit(2); }
if (argv.includes('--list')) { console.log(JSON.stringify(steps)); process.exit(0); }

const childEnv = { ...process.env };
delete childEnv[CI_WEBHOOK_VAR];

/** 명령 하나 — npm 과 같이 셸(sh -c)로. capture 면 출력을 그대로 흘리면서 꼬리만 들고 있는다.
 *  신호로 죽으면 sh 와 같이 128+신호 번호. 이 프로세스가 받은 SIGTERM·SIGINT 는 실행 중인 명령에 넘긴다(npm 과 같게). */
let current = null;
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { if (current) current.kill(sig); else process.exit(128 + os.constants.signals[sig]); });
function runStep(cmd, { capture }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, { shell: true, env: childEnv, stdio: capture ? ['inherit', 'pipe', 'pipe'] : 'inherit' });
    current = child;
    const buf = tailBuffer();
    if (capture) {
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8'); // 여러 바이트 글자가 조각 사이에서 깨지지 않게
      child.stdout.on('data', (d) => { process.stdout.write(d); buf.push(d); });
      child.stderr.on('data', (d) => { process.stderr.write(d); buf.push(d); });
    }
    child.on('error', (e) => { current = null; buf.push(`\n${e.name}: 실행 실패\n`); resolve({ code: 127, output: buf.text() }); });
    child.on('close', (code, signal) => { current = null; resolve({ code: code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1), output: buf.text() }); });
  });
}

const git = (args) => { try { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };

const deps = {
  runStep,
  log: (s) => console.log(s),
  commit: () => ({ sha: process.env.WORKERS_CI_COMMIT_SHA || git(['rev-parse', 'HEAD']), subject: git(['log', '-1', '--format=%s']) }),
  blogFiles: () => {
    const dir = path.join(ROOT, 'src/content/blog');
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => ({ slug: f.slice(0, -5), data: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }));
  },
  liveRecord: async () => {
    const { fetchPublicRecord, liveRecordSource } = await import('./sitemap-lastmod.mjs');
    const r = await fetchPublicRecord(liveRecordSource());
    return r.ok ? r.record : null;
  },
  targets: () => {
    const { config } = INDEXNOW;
    const f = path.join(ROOT, config.targetsFile);
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
  },
  waitLive: async () => {
    const { config, canonJson, waitForLiveBuild } = INDEXNOW;
    const local = path.join(ROOT, 'dist/client/sitemap-lastmod.json');
    if (!fs.existsSync(local)) return false;
    const base = (process.env.INDEXNOW_LIVE_BASE || config.live.base).replace(/\/+$/, '');
    const getText = async (u) => { const res = await fetch(u, { signal: AbortSignal.timeout(config.live.timeoutMs), cache: 'no-store' }); return { status: res.status, text: res.ok ? await res.text() : '' }; };
    return waitForLiveBuild({ want: canonJson(JSON.parse(fs.readFileSync(local, 'utf8'))), url: `${base}/sitemap-lastmod.json`, attempts: config.live.waitAttempts, intervalMs: Number(process.env.INDEXNOW_WAIT_MS) || config.live.waitIntervalMs, getText, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), log: (s) => console.log(`ci-run: ${s}`) });
  },
  post: async (url, body) => {
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body, signal: AbortSignal.timeout(10000) });
      return { ok: res.ok, status: res.status };
    } catch (e) { return { ok: false, error: typeof e?.name === 'string' && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'Error' }; }
  },
};
const INDEXNOW = phase === 'deploy' ? await import('./lib/indexnow-lib.mjs') : null;

const r = await runPhase({ phase, steps, env: process.env, deps });
process.exitCode = r.code;
