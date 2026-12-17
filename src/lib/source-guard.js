// 소스 금지 문자열 — scripts/check-chat-guard.mjs · scripts/check-mail-guard.mjs 와 자동 게시(api/linkedin/ingest)가 같은 기준을 쓴다.
//
// 왜 한 곳에: 자동 게시는 LinkedIn 글을 src/content/blog/<slug>.json 으로 커밋한다. 그 파일도 src/ 안이라
//   다음 verify 의 두 게이트가 그대로 훑는다. 글 안에 웹훅 주소·비밀값 이름·표식 문자열이 들어 있으면
//   배포 뒤 로컬 verify 가 깨지고, 무엇보다 비밀값 모양 문자열이 저장소에 실린다. 그래서 커밋 전에 같은 기준으로 막는다.
//
// ⚠ 이 파일도 src/ 안이다 — 게이트에 걸리지 않게 모든 문자열을 조각으로 조립한다(이름·주소·표식을 그대로 적지 않는다).
//   정규식도 문자열로 만들어 new RegExp 로 조립한다(원문이 정규식 자신에 맞지 않게).
// ⚠ .js 이고 다른 모듈을 import 하지 않는다 — node 스크립트와 Worker 가 같이 쓴다.

const j = (parts, sep = '_') => parts.join(sep);

// ── 구글챗(check-chat-guard) ──
/** 웹훅 비밀값 이름(앞부분) — 이걸 품은 이름(…_ALERT · …_LINKEDIN)은 모두 src/lib/chat-send.ts 에서만 */
export const CHAT_WEBHOOK_KEY = j(['GOOGLE', 'CHAT', 'WEBHOOK']);
export const ALERT_KEY = j(['GOOGLE', 'CHAT', 'WEBHOOK', 'ALERT']);
export const LINKEDIN_CHAT_KEY = j(['GOOGLE', 'CHAT', 'WEBHOOK', 'LINKEDIN']);
export const WEBHOOK_HOST = j(['chat', 'googleapis', 'com'], '.');
/** 알림 켜짐 표식 — src/lib/chat-mode.js 에만 */
export const CHAT_ON = j(['CHAT', 'MODE', 'ON']);
const CHAT_OFF = j(['CHAT', 'MODE', 'OFF']);

// ── 고객 메일(check-mail-guard) ──
export const GMAIL_KEYS = [j(['GMAIL', 'CLIENT', 'ID']), j(['GMAIL', 'CLIENT', 'SECRET']), j(['GMAIL', 'REFRESH', 'TOKEN'])];
export const PDF_KEYS = [j(['CF', 'BROWSER', 'TOKEN']), j(['CF', 'ACCOUNT', 'ID'])];
const NOTIFY_KEY = j(['INQUIRY', 'NOTIFY', 'TO']);
export const GMAIL_HOSTS = [j(['gmail', 'googleapis', 'com'], '.'), j(['oauth2', 'googleapis', 'com'], '.')];
// 접근 토큰 예비 주소(11-27) — src/lib/mail-send.ts 에만
export const TOKEN_BACKUP_PATH = j(['www', 'googleapis', 'com'], '.') + '/oauth2/';
export const PDF_PATHS = [j(['browser', 'rendering'], '-') + '/pdf', j(['browser', 'run'], '-') + '/pdf'];
export const MAIL_DEFINE = j(['__VANAM', 'MAIL', 'MODE__']);
export const MAIL_LIVE = j(['MAIL', 'MODE', 'LIVE']);
const MAIL_TEST = j(['MAIL', 'MODE', 'TEST']);
/** 메일 원문 조립 함수 이름 — src/lib/mail-send.ts(·mail-mime.js) 에서만 부른다 */
export const BUILD_MIME_RE = new RegExp('\\b' + 'build' + 'Mime' + '\\b');
// Google 비밀값 모양 — 새로고침 토큰은 '1//', 클라이언트 비밀은 'GOCSPX-' 로 시작한다.
// Cloudflare 토큰 모양 — 2026 새 형식은 'cfut_'(사용자) · 'cfat_'(계정) · 'cfk_'(전역 키) + 40자 + 검사값.
// 그리고 비밀값 이름에 값이 붙은 모양(빌드가 .env 값을 객체로 박아 넣은 흔적)
export const SECRET_RES = [
  new RegExp('\\b1\\/\\/0[0-9A-Za-z_-]{20,}'),
  new RegExp(j(['GOCSPX', '[0-9A-Za-z_-]{10,}'], '-')),
  new RegExp('\\bcf(?:ut|at|k)' + '_[0-9A-Za-z_-]{40,}'),
  new RegExp(`\\b(?:${[...GMAIL_KEYS, ...PDF_KEYS, NOTIFY_KEY].join('|')})["']?\\s*:\\s*["'\`][^"'\`\\s]+["'\`]`),
];

// 번들 비밀값 모양(scripts/check-secret-bundle.mjs ②) — 블로그 본문은 번역 메모리·글 목록으로 Worker 번들(dist/server)에도 들어간다.
//   그 게이트는 비밀값 이름 바로 뒤에 값이 붙은 모양(NAME: '값' · NAME ?? '값')을 dist/server 전체에서 찾는다. 자동 게시 글에
//   그런 글자가 있으면 배포 빌드가 실패하므로 커밋 전에 같은 이름으로 막는다. 이름 목록은 그 게이트의 SECRET_NAMES 와 같아야 한다
//   (scripts/test-auto-post-gates.mjs 가 그 파일에서 목록을 읽어 하나씩 확인한다). 번들러가 따옴표를 바꿔 실을 수 있어
//   글 파일(JSON)의 \" 도 따옴표로 본다(더 엄격하게).
export const BUNDLE_SECRET_NAMES = [
  j(['ADMIN', 'PASSWORD']), j(['SESSION', 'SECRET']), j(['TURNSTILE', 'SECRET']),
  j(['PAYPAL', 'CLIENT', 'ID']), j(['PAYPAL', 'SECRET']), j(['PAYPAL', 'WEBHOOK', 'ID']),
  ...GMAIL_KEYS, ...PDF_KEYS, NOTIFY_KEY, CHAT_WEBHOOK_KEY, ALERT_KEY, LINKEDIN_CHAT_KEY,
  j(['LINKEDIN', 'INGEST', 'KEY']), j(['GITHUB', 'BLOG', 'TOKEN']), j(['CI', 'CHAT', 'WEBHOOK']),
];
// 빌드 전용 변수 이름(scripts/check-secret-bundle.mjs ④ BUILD_ONLY_NAMES) — 그 게이트는 src/ 전체(블로그 JSON 포함)에서 이름만 보여도 실패한다.
//   자동 게시 글에 이름이 들어가면 빌드가 멈추므로 커밋 전에 막는다(목록이 같은지는 scripts/test-auto-post-gates.mjs 가 본다).
export const BUILD_ONLY_NAMES = [j(['CI', 'CHAT', 'WEBHOOK'])];
const BUNDLE_SECRET_VALUE_RE = new RegExp(`(?:\\b|["'])(?:${BUNDLE_SECRET_NAMES.join('|')})["']?\\s*(?::|\\?\\?)\\s*\\\\?["'\`][^"'\`\\s]`);

/**
 * 권한 없는 파일(블로그 JSON 등)에 있으면 안 되는 문자열 검사 — 두 게이트가 "그 파일 말고는 어디에도 없어야 한다"고 보는 항목 전부.
 * 걸린 항목의 이름만 돌려준다(걸린 글자 자체는 돌려주지 않는다 — 로그·알림에 비밀값이 실리지 않게).
 * @param {string} text
 * @returns {string[]} 빈 배열이면 통과
 */
export function contentGuardViolations(text) {
  const s = String(text ?? '');
  const out = [];
  if (s.includes(CHAT_WEBHOOK_KEY)) out.push('chat-webhook-name');
  if (s.includes(WEBHOOK_HOST)) out.push('chat-webhook-host');
  if (s.includes(CHAT_ON) || s.includes(CHAT_OFF)) out.push('chat-mode-marker'); // 게이트는 켜짐·꺼짐 표식 수를 모두 센다
  if (GMAIL_KEYS.some((k) => s.includes(k))) out.push('gmail-secret-name');
  if (GMAIL_HOSTS.some((h) => s.includes(h)) || s.includes(TOKEN_BACKUP_PATH)) out.push('gmail-host');
  if (PDF_KEYS.some((k) => s.includes(k))) out.push('pdf-secret-name');
  if (PDF_PATHS.some((p) => s.includes(p))) out.push('pdf-path');
  if (BUILD_MIME_RE.test(s)) out.push('mail-builder-name');
  if (s.includes(MAIL_DEFINE)) out.push('mail-mode-define');
  if (s.includes(MAIL_LIVE) || s.includes(MAIL_TEST)) out.push('mail-mode-marker');
  if (SECRET_RES.some((re) => re.test(s))) out.push('secret-shape');
  if (BUNDLE_SECRET_VALUE_RE.test(s)) out.push('bundle-secret-shape');
  if (BUILD_ONLY_NAMES.some((n) => s.includes(n))) out.push('build-only-name');
  return out;
}
