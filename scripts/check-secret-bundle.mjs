// 비밀값 번들 게이트.
// ① 소스 검사: src/ 에서 import.meta.env 사용을 찾아, 공개 값(MODE·DEV·PROD·SSR·BASE_URL·SITE·PUBLIC_*) 외에는 실패.
//    import.meta.env 는 빌드 때 값이 번들에 박히므로 비밀값은 cloudflare:workers 의 env 에서만 읽어야 한다.
// ② 번들 검사: dist/server 에서 비밀값 이름 바로 뒤에 빈 문자열이 아닌 문자열 값이 붙은 모양
//    (NAME: "값", "NAME": "값", .NAME ?? "값")을 찾으면 실패.
// ③ 자가 시험: ②의 검사가 잡아야 할 것은 잡고, 잡으면 안 되는 것은 통과시키는지 임시 폴더로 확인한다.
// 값은 절대 출력하지 않는다 — 이름·파일·줄만 출력한다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DIST_SERVER = path.join(ROOT, 'dist', 'server');

const SECRET_NAMES = [
  'ADMIN_PASSWORD',
  'SESSION_SECRET',
  'TURNSTILE_SECRET',
  'PAYPAL_CLIENT_ID',
  'PAYPAL_SECRET',
  'PAYPAL_WEBHOOK_ID',
  'GMAIL_CLIENT_ID',
  'GMAIL_CLIENT_SECRET',
  'GMAIL_REFRESH_TOKEN',
  'CF_BROWSER_TOKEN',
  'CF_ACCOUNT_ID',
  'INQUIRY_NOTIFY_TO',
  'GOOGLE_CHAT_WEBHOOK',
  'GOOGLE_CHAT_WEBHOOK_ALERT',
  'GOOGLE_CHAT_WEBHOOK_LINKEDIN',
  'LINKEDIN_INGEST_KEY',
  'GITHUB_BLOG_TOKEN',
];
const PUBLIC_ENV = new Set(['MODE', 'DEV', 'PROD', 'SSR', 'BASE_URL', 'SITE']);

const SECRET_VALUE_RE = new RegExp(
  `(?:\\b|["'])(${SECRET_NAMES.join('|')})["']?\\s*(?::|\\?\\?)\\s*["'\`][^"'\`\\s]`,
  'g',
);

const failures = [];

function walk(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(p, exts));
    else if (exts.includes(path.extname(ent.name))) out.push(p);
  }
  return out;
}

const rel = (p) => path.relative(ROOT, p);

// ① 소스 검사
function isCommentLine(line) {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('<!--');
}

const ENV_USE_RE = /import\.meta\.env(?:\s*\.\s*([A-Za-z_$][\w$]*)|\s*\[\s*["'`]([^"'`]+)["'`]\s*\])?/g;

for (const file of walk(SRC, ['.ts', '.js', '.mjs', '.astro'])) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (isCommentLine(line)) return;
    for (const m of line.matchAll(ENV_USE_RE)) {
      const name = m[1] ?? m[2];
      if (name && (PUBLIC_ENV.has(name) || name.startsWith('PUBLIC_'))) continue;
      failures.push(`소스: ${rel(file)}:${i + 1} — import.meta.env${name ? '.' + name : ' (동적 접근)'} 사용 금지 (cloudflare:workers 의 env 에서 읽을 것)`);
    }
  });
}

// ② 번들 검사
function scanBundle(dir) {
  const hits = [];
  for (const file of walk(dir, ['.mjs', '.js'])) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      for (const m of line.matchAll(SECRET_VALUE_RE)) {
        hits.push({ name: m[1], file, line: i + 1 });
      }
    });
  }
  return hits;
}

// ③ 자가 시험
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vanam-secret-gate-'));
  try {
    const bad = path.join(tmp, 'bad');
    const good = path.join(tmp, 'good');
    fs.mkdirSync(bad);
    fs.mkdirSync(good);
    fs.writeFileSync(path.join(bad, 'a.mjs'), 'export const env = { ADMIN_PASSWORD: "x1" };\n');
    fs.writeFileSync(path.join(good, 'b.mjs'), 'const v = env?.ADMIN_PASSWORD ?? ""; const n = "ADMIN_PASSWORD";\n');
    if (scanBundle(bad).length === 0) failures.push('자가 시험: 박힌 비밀값({ ADMIN_PASSWORD: "…" })을 잡지 못했다');
    if (scanBundle(good).length !== 0) failures.push('자가 시험: 정상 코드(env?.ADMIN_PASSWORD ?? "" / 이름 문자열)를 잘못 잡았다');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ② 실행
const bundleFiles = walk(DIST_SERVER, ['.mjs', '.js']);
if (bundleFiles.length === 0) {
  failures.push(`번들: ${rel(DIST_SERVER)} 에 .mjs/.js 번들이 없다 — 먼저 npm run build`);
} else {
  for (const h of scanBundle(DIST_SERVER)) {
    failures.push(`번들: ${rel(h.file)}:${h.line} — ${h.name} 에 문자열 값이 박혀 있다 (값은 출력하지 않음)`);
  }
}

if (failures.length) {
  console.error(`✗ check-secret-bundle — ${failures.length}건`);
  for (const f of failures) console.error('  ' + f);
  process.exit(1);
}
console.log('✓ check-secret-bundle');
