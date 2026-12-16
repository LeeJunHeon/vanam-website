// 화면 비교 검사(npm run visual) 전용 서버 — Playwright 의 webServer 가 띄우고 검사가 끝나면 끈다.
//
// 무엇을 띄우나: 이미 빌드된 dist/(npm run visual 이 먼저 npm run build 를 돌린다)를
//   wrangler dev --local 로 127.0.0.1 의 빈 포트에만 연다.
//
// 지키는 것:
//   - 실제 비밀값을 읽지 않는다. dist/server/.dev.vars·~/vanam-data/local.vars·.env 를 쓰지 않고,
//     임시 폴더에 가짜 값 파일을 새로 만들어 --env-file 로만 넘긴다
//     (wrangler 는 --env-file 이 있으면 .dev.vars 를 읽지 않는다).
//   - 운영 D1·로컬 D1(.wrangler/state)을 쓰지 않는다. 임시 폴더에 빈 D1 을 만들고 migrations/ 만 적용한다.
//   - 번들이 구글챗 알림 꺼짐·고객 메일 테스트 모드가 아니면 띄우지 않는다(scripts/check-*-guard.mjs 재사용).
//   - Cloudflare 빌드(WORKERS_CI)에서는 돌지 않는다.
//   - 값은 화면에 찍지 않는다.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanDist, judgeDist } from '../../scripts/check-chat-guard.mjs';
import { scanDist as scanMail, judgeDist as judgeMail } from '../../scripts/check-mail-guard.mjs';

const HOST = '127.0.0.1';
const PORT = Number(process.env.VISUAL_PORT || 4517);
const DIST = 'dist/server';
const CONFIG = join(DIST, 'wrangler.json');

const die = (msg) => { console.error(`\n✗ visual 서버 중단 — ${msg}`); process.exit(1); };

if (process.env.WORKERS_CI) die('WORKERS_CI 환경입니다. 화면 비교 검사는 맥미니에서만 돌린다.');
if (!existsSync(CONFIG)) die(`${CONFIG} 가 없습니다. npm run build 를 먼저 하세요(npm run visual 은 자동으로 한다).`);

// 번들 게이트 — 폼을 제출하지 않더라도 알림이 켜진 빌드는 띄우지 않는다.
{
  const errs = [...judgeDist(scanDist(DIST), {}), ...judgeMail(scanMail(DIST), {})];
  if (errs.length) die(`번들 게이트 실패:\n  ${errs.join('\n  ')}`);
  if (scanDist(DIST).markers[0]?.value !== 'CHAT_MODE_OFF') die('번들이 구글챗 알림 꺼짐(CHAT_MODE_OFF)이 아닙니다.');
  if (scanMail(DIST).markers[0]?.value !== 'MAIL_MODE_TEST') die('번들이 고객 메일 테스트 모드(MAIL_MODE_TEST)가 아닙니다.');
}

// 임시 폴더: 빈 D1 + 가짜 값 파일. 끝나면 지운다.
const TMP = mkdtempSync(join(tmpdir(), 'vanam-visual-'));
const STATE = join(TMP, 'state');
const ENV_FILE = join(TMP, 'visual.env');
const cleanup = () => { try { rmSync(TMP, { recursive: true, force: true }); } catch { /* 이미 없음 */ } };

// 키 이름만 .env.example 에서 모아 전부 빈 값으로 — 코드가 import.meta.env 폴백으로 내려가지 않게 한다.
const KEY_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;
const keys = readFileSync('.env.example', 'utf8').split('\n').map((l) => l.match(KEY_RE)?.[1]).filter(Boolean);
const vars = Object.fromEntries(keys.map((k) => [k, '']));
Object.assign(vars, {
  ADMIN_PASSWORD: `visual-fake-${randomBytes(12).toString('hex')}`,   // 가짜 · 매번 새로 · 저장하지 않음
  SESSION_SECRET: randomBytes(32).toString('base64'),
  PAYPAL_ENV: 'sandbox',
});
writeFileSync(ENV_FILE, Object.entries(vars).map(([k, v]) => `${k}="${v}"`).join('\n') + '\n', { mode: 0o600 });

const childEnv = {
  ...process.env,
  WRANGLER_SEND_METRICS: 'false',
  CLOUDFLARE_INCLUDE_PROCESS_ENV: 'false',   // 셸 환경변수가 워커 값으로 섞이지 않게
  CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'true',
};

// 빈 D1 에 스키마만 적용 (--local · 임시 폴더). 원격 옵션은 쓰지 않는다.
const mig = spawnSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'vanam-orders', '--local',
  '--config', CONFIG, '--persist-to', STATE], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...childEnv, CI: 'true' }, encoding: 'utf8' });
if (mig.status !== 0) { cleanup(); die(`임시 D1 마이그레이션 실패 (exit ${mig.status})\n${mig.stderr.slice(-2000)}`); }
console.log(`✓ 임시 D1(빈 DB) 준비 · 가짜 값 ${keys.length}개 · ${HOST}:${PORT}`);

const child = spawn('npx', ['wrangler', 'dev', '--config', CONFIG, '--local',
  '--persist-to', STATE, '--env-file', ENV_FILE, '--ip', HOST, '--port', String(PORT),
  '--show-interactive-dev-session=false', '--log-level', 'warn'], {
  stdio: ['ignore', 'inherit', 'inherit'],
  // detached 로 떼지 않는다 — Playwright 가 이 프로세스 그룹 전체(wrangler·workerd 포함)에 종료 신호를 보낸다.
  // (따로 떼면 workerd 가 남아 포트와 출력 파이프를 잡고 검사가 끝나지 않는다)
  env: childEnv,
});
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  try { child.kill('SIGTERM'); } catch { /* 이미 끝남 */ }
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* 이미 끝남 */ } cleanup(); process.exit(0); }, 3000).unref();
  child.once('exit', () => { cleanup(); process.exit(0); });
};
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, stop);
child.on('exit', (code) => { if (!stopping) { cleanup(); process.exit(code ?? 1); } });
