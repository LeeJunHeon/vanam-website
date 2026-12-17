// LinkedIn 회사 페이지 글 → 블로그 JSON 자동 게시 — 순수 함수 모음(네트워크·비밀값·D1 없음).
//
// 흐름(실제 호출은 src/pages/api/linkedin/ingest.ts):
//   Make(외부 자동화)가 매일 09:30 KST 에 회사 페이지 최근 글을 묶어 POST /api/linkedin/ingest 로 보낸다.
//   → 글 객체 정규화(normalizePost) → 처리 대상 판정(eligibility) → 기준 시각(CUTOFF_MS) → 기존 글·D1 중복 판정(isDuplicate)
//   → LinkedIn 공개 임베드로 대조(classifyEmbedCheck) → Workers AI 번역·제목(번역 메모리 linkedin-tm.js · buildAiRequest · parseAiJson · sanitizeAiText · judgeTranslation)
//   → 블로그 JSON 조립(buildPostDraft) → 스키마(blog-schema.js)·금지 문자열(source-guard.js) 검사 → GitHub 한 커밋.
//
// ⚠ .js 이고 순수 모듈만 import 한다 — node 테스트(scripts/test-linkedin-ingest.mjs)와 Worker 가 같은 함수를 쓴다.
// ⚠ Workers Free 의 요청당 CPU 10ms — 여기 함수는 모두 글 몇 건·문자열 몇 KB 단위라 가볍다(정규식 한 번씩).
import { linkedInUrnOf } from './linkedin-embed.js';
import { blogMetaDescription, blogPageTitle, MIN_DESC } from './blog-meta.js';

// ── 상수 ─────────────────────────────────────────────────────────────────
/** 반암(VanaM Inc.) LinkedIn 회사 페이지. 이 작성자의 글만 게시한다. */
export const ORG_URN = 'urn:li:organization:104792234';
/**
 * 기준 시각 — 이 시각 이후에 작성된 글만 처리한다(번호 >> 22 = 작성 시각 ms).
 *   2026-05-13T09:48:46+09:00 은 기존 마지막 글 selectusa-summit-2026-thank-you(urn:li:activity:7460128869891608576,
 *   작성 2026-05-13T09:48:45.074+09:00) 바로 뒤다. 그 전 글은 사람이 이미 블로그에 옮겼거나 일부러 뺀 글이라 다시 만들지 않는다.
 */
export const CUTOFF_MS = Date.parse('2026-05-13T09:48:46+09:00');
/** 같은 글의 다른 URN(share ↔ activity ↔ ugcPost)은 번호가 달라도 작성 시각이 거의 같다 — ±3초 안이면 같은 글로 본다. */
export const DUP_WINDOW_MS = 3000;
/** 한 요청에 새로 처리할 최대 글 수(오래된 글부터). 나머지는 pending 으로 응답하고 다음 요청 때 이어서 처리한다. */
export const MAX_PER_REQUEST = 3;
/** 한 글의 시도가 이 횟수에 이르면 failed 로 바꾸고 자동 재시도를 멈춘다. */
export const MAX_ATTEMPTS = 3;
/** 요청 본문 최대 길이(글자). */
export const BODY_LIMIT = 200_000;
/** 비밀값 LINKEDIN_INGEST_KEY 최소 길이 — 이보다 짧으면 기능을 끈다(503). 생성: openssl rand -hex 32 (64자) */
export const MIN_INGEST_KEY_LEN = 32;
/**
 * Workers AI 모델 — 한 곳에서만 바꾼다.
 *   gpt-oss-120b: Workers Free 포함(계정 전체 하루 10,000 뉴런 무료 · ERP 챗봇과 공유) · $0.35/M 입력 · $0.75/M 출력 토큰
 *   (≈ 입력 31,800 · 출력 68,200 뉴런/백만 토큰). 글 1건 ≈ 입력 2천 + 출력 2천 토큰 ≈ 200 뉴런.
 *   바인딩은 Responses API 형식(instructions·input·reasoning)을 받는다. 대안: '@cf/google/gemma-4-26b-a4b-it'(messages 형식).
 */
export const AI_MODEL = '@cf/openai/gpt-oss-120b';
/** 사이트 주소(알림 문구의 한국어 페이지 링크). */
export const SITE = 'https://vanam.co.kr';

// ── 비밀값 비교 ─────────────────────────────────────────────────────────
/**
 * 상수 시간 문자열 비교 — 길이가 달라도 긴 쪽 길이만큼 끝까지 돈다(어디서 틀렸는지 시간으로 새지 않게).
 * @param {unknown} a @param {unknown} b
 */
export function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const x = enc.encode(a), y = enc.encode(b);
  const n = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** 비밀값 정리(대시보드 입력칸의 개행·따옴표) — 값은 돌려만 주고 어디에도 남기지 않는다. @param {unknown} raw */
export const cleanSecret = (raw) => (typeof raw === 'string' ? raw.trim().replace(/^["']|["']$/g, '') : '');

// ── 요청 본문 → 글 객체 ─────────────────────────────────────────────────
/** {"posts":[...]} 또는 최상위 배열 → 배열. 아니면 null. @param {unknown} json */
export function extractPosts(json) {
  if (Array.isArray(json)) return json;
  if (json && typeof json === 'object' && Array.isArray(/** @type {any} */ (json).posts)) return /** @type {any} */ (json).posts;
  return null;
}

/** 키 이름 정리 — 대소문자·공백·기호를 무시한다("Post ID" = "postId" = "post_id"). @param {string} k */
const normKey = (k) => k.toLowerCase().replace(/[^a-z0-9]/g, '');
// LinkedIn Posts API 키와 Make 표시 이름을 모두 받는다. 모르는 키는 무시한다.
const ALIASES = {
  urn: ['id', 'postid'],
  author: ['author', 'authorid'],
  commentary: ['commentary', 'posttext'],
  visibility: ['visibility'],
  lifecycleState: ['lifecyclestate'],
  publishedAt: ['publishedat'],
  reshareContext: ['resharecontext'],
};

/**
 * Make·LinkedIn 글 객체 → 정규화된 글(필드가 없으면 빈 값). 객체가 아니면 null.
 * @param {unknown} raw
 * @returns {null | { urn: string, author: string, commentary: string, visibility: string, lifecycleState: string, publishedAt: number | null, isReshare: boolean }}
 */
export function normalizePost(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  /** @type {Record<string, unknown>} */
  const byKey = {};
  for (const [k, v] of Object.entries(raw)) {
    const nk = normKey(k);
    if (!(nk in byKey)) byKey[nk] = v;
  }
  /** @param {string[]} names */
  const pick = (names) => { for (const n of names) if (n in byKey) return byKey[n]; return undefined; };
  const str = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
  const reshare = pick(ALIASES.reshareContext);
  const pub = pick(ALIASES.publishedAt);
  const commentary = pick(ALIASES.commentary);
  return {
    urn: str(pick(ALIASES.urn)),
    author: str(pick(ALIASES.author)),
    commentary: typeof commentary === 'string' ? commentary : '',
    visibility: str(pick(ALIASES.visibility)).toUpperCase(),
    lifecycleState: str(pick(ALIASES.lifecycleState)).toUpperCase(),
    publishedAt: typeof pub === 'number' && Number.isFinite(pub) ? pub : typeof pub === 'string' && Number.isFinite(Date.parse(pub)) ? Date.parse(pub) : null,
    isReshare: reshare != null && reshare !== '' && !(typeof reshare === 'object' && Object.keys(reshare).length === 0),
  };
}

const URN_RE = /^urn:li:(share|ugcPost|activity):(\d{1,25})$/;

/**
 * 처리 대상인가 — 작성자 · 공개 · 게시됨 · URN 모양. 아니면 제외 사유.
 * @param {ReturnType<typeof normalizePost>} p
 * @returns {{ ok: true, kind: string, id: string } | { ok: false, reason: string }}
 */
export function eligibility(p) {
  if (!p) return { ok: false, reason: 'not_object' };
  const m = URN_RE.exec(p.urn);
  if (!m) return { ok: false, reason: p.urn ? 'bad_id' : 'missing_id' };
  if (p.author !== ORG_URN) return { ok: false, reason: p.author ? 'other_author' : 'missing_author' };
  if (p.visibility !== 'PUBLIC') return { ok: false, reason: p.visibility ? 'not_public' : 'missing_visibility' };
  if (p.lifecycleState !== 'PUBLISHED') return { ok: false, reason: p.lifecycleState ? 'not_published' : 'missing_lifecycle_state' };
  return { ok: true, kind: m[1], id: m[2] };
}

// ── 번호 → 시각 ─────────────────────────────────────────────────────────
/** LinkedIn 번호 → 작성 시각(ms, 앞 41비트). 숫자가 아니면 NaN. @param {string} id */
export function urnTimeMs(id) {
  if (!/^\d{1,25}$/.test(String(id))) return NaN;
  return Number(BigInt(id) >> 22n);
}
/** ms → KST 날짜(YYYY-MM-DD). @param {number} ms */
export const kstDateOf = (ms) => new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 10);
/** 기준 시각 이후인가. @param {number} ms */
export const isAfterCutoff = (ms) => Number.isFinite(ms) && ms >= CUTOFF_MS;

/**
 * 기존 블로그 목록(빌드 때 번들에 들어간 최소 목록: slug·title·title_ko·url·linkedinUrl) → 번호·시각 목록.
 * @param {{ slug: string, title?: string, title_ko?: string, url?: string, linkedinUrl?: string }[]} rows
 */
export function indexFromRows(rows) {
  const out = [];
  for (const r of rows ?? []) {
    const ids = new Set([linkedInUrnOf(r.url)?.id, linkedInUrnOf(r.linkedinUrl)?.id].filter(Boolean));
    if (!ids.size) out.push({ slug: r.slug, id: null, ts: NaN, title: r.title ?? '', title_ko: r.title_ko ?? '' });
    for (const id of ids) out.push({ slug: r.slug, id, ts: urnTimeMs(/** @type {string} */ (id)), title: r.title ?? '', title_ko: r.title_ko ?? '' });
  }
  return out;
}

/**
 * 이미 있는 글인가 — 같은 번호이거나 작성 시각이 ±3초 안.
 * @param {{ id: string, ts: number }} post @param {{ id: string | null, ts: number }[]} known
 * @returns {null | { id: string | null, ts: number }} 겹친 항목
 */
export function isDuplicate(post, known) {
  for (const k of known) {
    if (k.id && k.id === post.id) return k;
    if (Number.isFinite(k.ts) && Number.isFinite(post.ts) && Math.abs(k.ts - post.ts) <= DUP_WINDOW_MS) return k;
  }
  return null;
}

// ── 게시했는데 사이트에 반영되지 않은 글 ─────────────────────────────────
// 2026-12-17: 자동 게시 커밋(2dc5007)의 Cloudflare 빌드가 실패해, 구글챗에는 "게시" 알림이 갔는데 사이트에는 글이 없었다(아무도 몰랐다).
//   지금 배포된 Worker 의 빌드 때 글 목록(virtual:vanam-blog-index)은 그 배포를 만든 빌드의 글이다 — 빌드가 실패하면 옛 목록이 남는다.
//   그래서 "D1 에 게시로 기록된 지 30분이 지났는데 빌드 때 목록에 slug 가 없다" = 배포에 반영되지 않았다(빌드 실패 가능).
//   추가 요청·스키마 변경 없이 판정한다(페이지를 직접 받아 보는 방식은 글마다 하위 요청이 들고, 캐시·배포 전파 지연에 흔들린다).
//   7일이 지난 기록은 보지 않는다(사람이 일부러 지운 글이 계속 알림이 되지 않게 — 그 전에는 매일 알린다).
/** 게시 뒤 이 시간이 지나도 빌드 때 목록에 없으면 반영 안 됨으로 본다(Cloudflare 빌드 1~2분 + 여유). */
export const UNDEPLOYED_MIN_AGE_MS = 30 * 60 * 1000;
/** 이보다 오래된 게시 기록은 보지 않는다. */
export const UNDEPLOYED_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
/**
 * D1 기록 중 게시했는데 지금 배포에 없는 글.
 * @param {{ urn: string, status: string, slug: string | null, updated_at?: string | null }[]} rows D1 linkedin_posts
 * @param {Iterable<string>} deployedSlugs 빌드 때 글 목록의 slug
 * @param {number} nowMs
 * @returns {{ urn: string, slug: string, publishedAt: string, ageMin: number }[]}
 */
export function findUndeployed(rows, deployedSlugs, nowMs) {
  const have = new Set(deployedSlugs);
  const out = [];
  for (const r of rows ?? []) {
    if (r?.status !== 'published' || !r.slug || have.has(r.slug)) continue;
    const t = Date.parse(String(r.updated_at ?? ''));
    if (!Number.isFinite(t)) continue;
    const age = nowMs - t;
    if (age >= UNDEPLOYED_MIN_AGE_MS && age <= UNDEPLOYED_MAX_AGE_MS) out.push({ urn: r.urn, slug: r.slug, publishedAt: String(r.updated_at), ageMin: Math.floor(age / 60000) });
  }
  return out;
}

// ── LinkedIn little text format → 본문 ───────────────────────────────────
// 예약 문자 — 원문에서는 백슬래시로 이스케이프돼 온다(\# \( \) \[ \] …).
const LT_ESC = /\\([\\|{}@[\]()<>#*_~])/g;
const unesc = (s) => s.replace(LT_ESC, '$1');
/**
 * little text → 사람이 읽는 본문. 멘션 @[이름](urn:li:…) → 이름 · {hashtag|\#|태그} → #태그 · 백슬래시 이스케이프 풀기.
 * 줄바꿈·이모지·해시태그는 유지한다(\r\n → \n · 3줄 이상 빈 줄은 2줄로 · 줄 끝 공백 제거).
 * @param {unknown} s
 */
export function littleTextToPlain(s) {
  if (typeof s !== 'string') return '';
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/\{hashtag\|\\?#\|((?:\\.|[^}\\])*)\}/g, (_m, tag) => `#${unesc(tag)}`)
    .replace(/@\[((?:\\.|[^\]\\])*)\]\(urn:li:[A-Za-z]+:[^)\s]+\)/g, (_m, name) => unesc(name))
    .replace(LT_ESC, '$1')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ── 원문 언어 ───────────────────────────────────────────────────────────
/** 한글 비율로 원문 언어를 정한다 — 한글 / (한글 + 라틴 문자) ≥ 0.3 이면 'ko'. 해시태그·이름 영어가 섞여도 한국어 글로 잡힌다. @param {string} text */
export function detectLang(text) {
  const s = String(text ?? '');
  const ko = (s.match(/[가-힣ㄱ-ㆎ]/g) ?? []).length;
  const en = (s.match(/[A-Za-z]/g) ?? []).length;
  return ko > 0 && ko / (ko + en) >= 0.3 ? 'ko' : 'en';
}

// ── 번역 언어 검사 ──────────────────────────────────────────────────────
// AI 가 번역 대신 원문을 그대로 돌려주는 일이 있다(2026-12-17 운영 시험: 영어 원문의 body_ko 가 원문과 글자까지 같았는데
//   숫자만 보던 검사를 통과했다). 그래서 번역이 정말 목표 언어로 되었는지 본다 — 방식은 detectLang 과 같은 한글 비율.
// 판정 전에 해시태그(#…)·URL·이모지를 뺀다 — 번역 규칙상 원문 그대로 두는 부분이라 비율을 흐린다.
// 문턱값(2026-12-17, 기존 53편의 body·body_ko 를 같은 방식으로 잰 값):
//   body(영어) 한글 비율 최대 0.017(rochester-business-journal-feature) · body_ko(한국어) 최소 0.330(photonics-west-thank-you-spie, 고유명사 많음)
//   → 목표가 한국어면 ≥ 0.2, 목표가 영어면 ≤ 0.1. 양쪽 모두 기존 글과 0.08 이상 떨어져 있고,
//     번역 안 된 글(영어 원문 ≈ 0 · 한국어 원문 ≥ 0.3, detectLang 기준)과는 크게 떨어져 있다.
// 원문 그대로(공백 정리 후 같음)는 글자가 1자라도 있으면 실패다(짧은 글 "Proud moment! #CES2026" 도 번역해야 한다).
//   해시태그·URL·이모지뿐인 글(판정할 글자 0자)만 원문 그대로를 받아들인다.
// 한글 비율 판정은 글자가 LANG_MIN_LETTERS 이상일 때만 한다 — 짧은 글은 고유명사 몇 개로 비율이 크게 흔들린다.
// ⚠ 글자 수 기준이라, 한 문장만 번역하고 나머지를 원문으로 둔 '반쯤 번역'은 못 잡을 수 있다(기존 글과의 간격을 지키려고 문턱을 올리지 않았다).
export const LANG_MIN_LETTERS = 20;
export const KO_TARGET_MIN = 0.2;
export const EN_TARGET_MAX = 0.1;
/** 언어 판정용 — 해시태그·URL·이모지(이모지 변형 선택자·ZWJ 포함)를 공백으로. @param {string} text */
export const stripForLang = (text) => String(text ?? '')
  .replace(/https?:\/\/\S+|www\.\S+/gi, ' ')
  .replace(/#[\p{L}\p{N}_]+/gu, ' ')
  .replace(/[\p{Extended_Pictographic}‍️\u{1f3fb}-\u{1f3ff}]/gu, ' ');
/** 한글 수 · 라틴 수 · 한글 비율(글자가 없으면 null). @param {string} text */
export function langStats(text) {
  const s = stripForLang(text);
  const ko = (s.match(/[가-힣ㄱ-ㆎ]/g) ?? []).length;
  const en = (s.match(/[A-Za-z]/g) ?? []).length;
  return { ko, en, ratio: ko + en ? ko / (ko + en) : null };
}
/** 원문 언어 — detectLang 을 해시태그·URL·이모지를 뺀 글에 쓴다(영어 해시태그가 많은 한국어 글을 영어로 잘못 보지 않게).
 *  언어 검사와 같은 기준이라, 원문 칸 배치와 번역 판정이 어긋나지 않는다. @param {string} text @returns {'en' | 'ko'} */
export const srcLangOf = (text) => /** @type {'en' | 'ko'} */ (detectLang(stripForLang(text)));
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
/**
 * 번역을 받아들일 수 있는가(숫자 검사와 별개). 제목에는 쓰지 않는다(고유명사만으로 된 제목이 있다).
 * @param {string} source @param {string} translation @param {'en' | 'ko'} srcLang
 * @returns {{ ok: boolean, reason: null | 'empty' | 'same' | 'language', target: 'en' | 'ko', ratio: number | null }}
 *   reason: empty 번역 없음 · same 원문과 같음(공백 정리 후) · language 목표 언어가 아님
 */
export function checkTranslationLang(source, translation, srcLang) {
  const target = srcLang === 'ko' ? 'en' : 'ko';
  const t = langStats(translation);
  if (!squash(translation)) return { ok: false, reason: 'empty', target, ratio: t.ratio };
  const src = langStats(source);
  if (src.ko + src.en === 0) return { ok: true, reason: null, target, ratio: t.ratio };
  if (squash(translation) === squash(source)) return { ok: false, reason: 'same', target, ratio: t.ratio };
  if (src.ko + src.en < LANG_MIN_LETTERS) return { ok: true, reason: null, target, ratio: t.ratio };
  const good = t.ratio !== null && (target === 'ko' ? t.ratio >= KO_TARGET_MIN : t.ratio <= EN_TARGET_MAX);
  return good ? { ok: true, reason: null, target, ratio: t.ratio } : { ok: false, reason: 'language', target, ratio: t.ratio };
}
// ── 핵심 용어 검사(안전망) ──────────────────────────────────────────────
// 같은 글이 시험 번역 두 번에 "박막" / "얇은 필름"으로 갈렸다(2026-12-17 운영 ?dry=1). 용어는 번역 메모리 예시(lib/linkedin-tm.js)가
//   먼저 붙잡고, 이 검사는 그래도 어긋난 번역을 잡는 안전망이다. 코드로 강제하는 용어는 박막 하나뿐이다(손으로 관리하는 용어집은 두지 않는다).
//   영→한: 원문에 thin film · thin films · thin-film 이 있으면 번역에 "박막"이 있어야 하고 "얇은 필름"·"얇은 막"은 없어야 한다.
//          단 번역에 thin film 이 영어 그대로 남아 있어도 된다 — 고유명사(VanaM Thin Film Semiconductors)는 원문 표기를 지킨다
//          (기존 ces-2025-day-1 이 그렇다: 원문의 thin film 은 회사 이름 하나뿐이고 body_ko 에 "박막"이 없다).
//   한→영: 원문에 "박막"이 있으면 번역에 thin film 계열이 있어야 한다.
//   해시태그·URL 안의 표기(#ThinFilms 등)는 뺀다 — 언어 검사와 같은 stripForLang 기준.
//   기존 53편의 (body, body_ko) 는 양방향 모두 통과한다(테스트). 개수까지 맞추는 규칙은 기존 mrs-fall-2025-one-week
//   (thin film 1회 ↔ 박막 2회)이 걸려서 쓰지 않고, 있음/없음만 본다.
const THIN_FILM_RE = /\bthin(?:\s+|-)films?\b/i;
const BAKMAK_RE = /박막/;
const BAD_KO_TERM_RE = /얇은\s*(?:필름|막(?!대))/; // '얇은 막대'(막대기)는 다른 말이라 뺀다
/**
 * 박막 용어가 맞는가. @param {string} source @param {string} translation @param {'en' | 'ko'} srcLang
 * @returns {boolean}
 */
export function termsOk(source, translation, srcLang) {
  const src = stripForLang(source), tr = stripForLang(translation);
  if (srcLang === 'ko') return !BAKMAK_RE.test(src) || THIN_FILM_RE.test(tr);
  if (!THIN_FILM_RE.test(src)) return true;
  return !BAD_KO_TERM_RE.test(tr) && (BAKMAK_RE.test(tr) || THIN_FILM_RE.test(tr));
}

/** @typedef {'numbers' | 'untranslated' | 'terms'} VerdictReason */
/**
 * 번역 판정 — 숫자 일치 && 언어 검사 && 핵심 용어. 실패 사유 목록:
 *   'numbers'(숫자) · 'untranslated'(비었거나 원문 그대로이거나 목표 언어 아님) · 'terms'(thin film ↔ 박막).
 * @param {string} source @param {string} translation @param {'en' | 'ko'} srcLang
 * @returns {{ ok: boolean, reasons: VerdictReason[], target: 'en' | 'ko' }}
 */
export function judgeTranslation(source, translation, srcLang) {
  const lang = checkTranslationLang(source, translation, srcLang);
  const reasons = /** @type {VerdictReason[]} */ ([]);
  if (!lang.ok) reasons.push('untranslated');
  // 비었거나 원문 그대로면 숫자 검사는 뜻이 없다(원문 그대로면 숫자는 당연히 같다)
  if (lang.reason !== 'empty' && lang.reason !== 'same' && !numbersMatch(source, translation).ok) reasons.push('numbers');
  // 목표 언어로 번역된 글에만 용어를 본다(번역이 안 됐으면 '번역 안 됨' 하나로 충분하다)
  if (lang.ok && !termsOk(source, translation, srcLang)) reasons.push('terms');
  return { ok: !reasons.length, reasons, target: lang.target };
}
/**
 * 용어만 어긋났는가 — 이때는 번역을 원문으로 바꾸지 않고 그대로 쓴다(사람이 용어만 확인). @param {{ reasons: VerdictReason[] }} v
 */
export const onlyTermsFailed = (v) => v.reasons.length > 0 && v.reasons.every((r) => r === 'terms');
const LANG_NAME = { en: 'English', ko: 'Korean' };
/**
 * 사유: numbers 숫자 불일치 · untranslated 번역 안 됨 · terms 핵심 용어(박막) · titles 제목 빠짐 · broken 응답이 JSON 이 아님 · retry_error 재생성 호출 실패.
 * @typedef {'numbers' | 'untranslated' | 'terms' | 'titles' | 'broken' | 'retry_error'} AiIssue
 */
/**
 * 재생성(2번째 시도) 안내 — 첫 시도의 실패 사유에 맞춘다.
 * @param {AiIssue[]} reasons @param {'en' | 'ko'} target
 */
export function retryNoteFor(reasons, target) {
  const notes = [];
  if (reasons.includes('broken')) return 'Your previous answer was not a valid JSON object. Answer with ONLY the JSON object described above.';
  if (reasons.includes('titles')) notes.push('Your previous answer was missing "title_en" or "title_ko". Return all three fields.');
  if (reasons.includes('untranslated')) notes.push(`Your previous translation was not written in ${LANG_NAME[target]} (it was empty or left in the original language). You MUST translate the post into ${LANG_NAME[target]}.`);
  if (reasons.includes('numbers')) notes.push('Your previous translation changed or dropped some numbers. Copy every number exactly.');
  if (reasons.includes('terms')) {
    notes.push(target === 'ko'
      ? 'Your previous translation rendered "thin film" incorrectly. Translate thin film / thin films / thin-film as "박막" (never "얇은 필름" or "얇은 막"), as in the reference translations.'
      : 'Your previous translation did not render "박막" correctly. Translate 박막 as "thin film" (or "thin films" / "thin-film"), as in the reference translations.');
  }
  return notes.join(' ');
}
/**
 * '번역 확인 필요' 알림의 사유 한 줄 — 두 시도의 사유를 합쳐 받는다(제목 빠짐은 알림에 넣지 않는다 — 게시된 글은 제목이 있다).
 * @param {AiIssue[]} reasons @param {'en' | 'ko'} target
 */
export function reviewReasonText(reasons, target) {
  const out = [];
  if (reasons.includes('untranslated')) out.push(`번역 안 됨(${target === 'ko' ? '한국어' : '영어'}로 번역되지 않음)`);
  if (reasons.includes('numbers')) out.push('숫자 불일치(원문과 번역의 숫자가 다름)');
  if (reasons.includes('terms')) out.push('용어 확인 필요(thin film ↔ 박막)');
  if (reasons.includes('broken')) out.push('재생성 응답 깨짐');
  if (reasons.includes('retry_error')) out.push('재생성 호출 실패');
  return out.join(' · ') || '번역 확인 필요';
}

// ── AI 출력 문자 정리 ───────────────────────────────────────────────────
// AI 가 원문에 없는 줄바꿈 방지 하이픈·특수 공백을 넣는다(2026-12-17 운영 시험: "Thin‑Film" 의 U+2011).
//   원문에 없는 것만 일반 문자로 바꾼다 — 원문에 있으면 그대로 둔다. 원문(source)은 바꾸지 않는다.
//   em dash(—) · en dash(–) · 둥근 따옴표 · 이모지는 건드리지 않는다.
const AI_CHAR_FIX = [['‐', '-'], ['‑', '-'], [' ', ' '], [' ', ' '], [' ', ' ']];
/**
 * 글자가 아닌 값은 그대로 돌려준다(제목 없음 처리는 cleanTitle) — 반환 형은 받은 형과 같다.
 * @template T
 * @param {T} text AI 가 만든 글 @param {string} source 원문
 * @returns {T}
 */
export function sanitizeAiText(text, source) {
  if (typeof text !== 'string') return text;
  const src = String(source ?? '');
  let out = text;
  for (const [ch, to] of AI_CHAR_FIX) if (!src.includes(ch)) out = out.split(ch).join(to);
  return /** @type {T} */ (/** @type {unknown} */ (out));
}

// ── 요약(excerpt) ───────────────────────────────────────────────────────
/** 기존 53편의 규칙: 본문 첫 줄(** 제거) · 160자를 넘으면 160자에서 자르고 "…". @param {string} body */
export function excerptOf(body) {
  const line = (body ?? '').split('\n').map((l) => l.trim()).find((l) => l) ?? '';
  const s = line.replace(/\*\*/g, '');
  return s.length > 160 ? `${s.slice(0, 160).trimEnd()}…` : s;
}

// ── 날짜 문구 ───────────────────────────────────────────────────────────
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** 'YYYY-MM-DD' → { en: 'December 16, 2026', ko: '2026년 12월 16일', enMonth: 'December 2026', koMonth: '2026년 12월' } @param {string} ymd */
export function dateWords(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return { en: `${MONTHS_EN[m - 1]} ${d}, ${y}`, ko: `${y}년 ${m}월 ${d}일`, enMonth: `${MONTHS_EN[m - 1]} ${y}`, koMonth: `${y}년 ${m}월` };
}

// ── 검색 설명 60자 보강 ─────────────────────────────────────────────────
/**
 * 상세 페이지 검색 설명(BlogPost.astro 와 같은 계산 — blog-meta.js)이 60자 이상이 되도록 excerpt 를 보강한다.
 *   순서: 그대로 → 앞에 제목("제목 — 요약") → 끝에 날짜("(LinkedIn, December 16, 2026)" / "(LinkedIn, 2026년 12월 16일)")
 *   → 그래도 짧으면 고정 문장 한 줄(반암 LinkedIn 소식). 실패하면 ok:false.
 * @param {{ title: string, excerpt: string, body: string, isKo: boolean, date: string }} p
 * @returns {{ ok: boolean, excerpt: string, steps: string[], length: number }}
 */
export function ensureMetaDescription({ title, excerpt, body, isKo, date }) {
  const len = (ex) => blogMetaDescription({ title, excerpt: ex, bodyMd: body, isKo }).length;
  const steps = [];
  let ex = excerpt;
  if (len(ex) >= MIN_DESC) return { ok: true, excerpt: ex, steps, length: len(ex) };
  ex = ex && !ex.toLowerCase().startsWith(title.toLowerCase()) ? `${title} — ${ex}` : (ex || title);
  steps.push('title');
  if (len(ex) >= MIN_DESC) return { ok: true, excerpt: ex, steps, length: len(ex) };
  const w = dateWords(date);
  ex = `${ex} ${isKo ? `(LinkedIn, ${w.ko})` : `(LinkedIn, ${w.en})`}`;
  steps.push('date');
  if (len(ex) >= MIN_DESC) return { ok: true, excerpt: ex, steps, length: len(ex) };
  ex = `${ex} ${isKo ? 'VanaM Inc.의 LinkedIn 소식입니다.' : 'An update from VanaM Inc. on LinkedIn.'}`;
  steps.push('sentence');
  return { ok: len(ex) >= MIN_DESC, excerpt: ex, steps, length: len(ex) };
}

// ── 숫자 검사(번역) ─────────────────────────────────────────────────────
const MONTH_RE = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/gi;
const MONTH_IDX = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/** 숫자 묶음(천 단위 쉼표 제거 · 정수는 앞자리 0 제거). @param {string} text */
export function numberTokens(text) {
  const out = new Set();
  for (const m of String(text ?? '').matchAll(/\d+(?:[.,:]\d+)*/g)) {
    let t = m[0].replace(/,(?=\d{3}(?!\d))/g, '');
    if (/^\d+$/.test(t)) t = String(Number(t));
    out.add(t);
  }
  return out;
}
const monthNumsByName = (s) => new Set([...String(s).matchAll(MONTH_RE)].map((m) => MONTH_IDX[/** @type {keyof typeof MONTH_IDX} */ (m[1].slice(0, 3).toLowerCase())]));
const monthNumsByKo = (s) => new Set([...String(s).matchAll(/(\d{1,2})\s*월/g)].map((m) => Number(m[1])));
/**
 * 원문과 번역문의 숫자 묶음이 같은가. 월 이름 ↔ 숫자(September ↔ 9월)는 허용한다.
 * @param {string} src @param {string} tgt
 * @returns {{ ok: boolean, missing: string[], extra: string[] }}
 */
export function numbersMatch(src, tgt) {
  const a = numberTokens(src), b = numberTokens(tgt);
  const byName = new Set([...monthNumsByName(src), ...monthNumsByName(tgt)]);
  const byKo = new Set([...monthNumsByKo(src), ...monthNumsByKo(tgt)]);
  const excused = (t) => /^\d+$/.test(t) && byName.has(Number(t)) && byKo.has(Number(t));
  const missing = [...a].filter((t) => !b.has(t) && !excused(t));
  const extra = [...b].filter((t) => !a.has(t) && !excused(t));
  return { ok: !missing.length && !extra.length, missing, extra };
}

// ── 제목·slug ──────────────────────────────────────────────────────────
/** AI 제목 정리 — 따옴표·해시태그·줄바꿈 제거, 공백 정리, 100자 제한. @param {unknown} t */
export function cleanTitle(t) {
  if (typeof t !== 'string') return '';
  return t
    // 꺾쇠·제어 문자는 뺀다 — 제목은 JSON-LD <script> 안에도 들어간다(BlogPost·News). 출력 쪽도 이스케이프하지만 이중으로 막는다.
    .replace(/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/g, '')
    .replace(/[\r\n]+/g, ' ')
    // 세로줄(|)은 뺀다 — 블로그 <title> 은 "제목 | 접미사"라, 제목에 "| …"가 있으면 다른 글의 페이지 제목과 겹칠 수 있다(blogPageTitle)
    .replace(/\|/g, ' ')
    .replace(/^[\s"'“”‘’「」『』]+|[\s"'“”‘’「」『』]+$/g, '')
    .replace(/\s#\S+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    .trim();
}

/**
 * 기존 제목과 겹치지 않게(대소문자 무시) — 겹치면 " — December 2026" / " — 2026년 12월", 그래도 겹치면 " (2)"…
 * @param {string} title @param {Set<string>} takenLower 소문자 제목 집합 @param {string} suffix
 */
export function uniqueTitle(title, takenLower, suffix) {
  if (!takenLower.has(title.toLowerCase())) return title;
  const base = `${title} — ${suffix}`;
  if (!takenLower.has(base.toLowerCase())) return base;
  for (let i = 2; i < 100; i++) { const t = `${base} (${i})`; if (!takenLower.has(t.toLowerCase())) return t; }
  return `${base} (${Date.now()})`;
}

/**
 * 제목 고르기 — 글 제목(대소문자 무시)도, 그 제목으로 만들어질 페이지 <title>(blogPageTitle)도 겹치지 않는 첫 후보.
 *   후보: 그대로 → " — December 2026" → " — December 2026 (2)" … (uniqueTitle 과 같은 순서)
 *   페이지 제목까지 보는 이유: "제목 | 접미사"가 65자를 넘으면 제목만 쓰므로, 긴 고유명사 제목을 EN·KO 에 똑같이 받으면
 *   /blog/x 와 /ko/blog/x 의 <title> 이 같아져 빌드 게이트(check-page-titles ③)가 실패한다.
 * @param {string} title @param {Set<string>} takenLower 소문자 글 제목 @param {Set<string>} takenPages 페이지 <title>(EN·KO 모두)
 * @param {string} suffix @param {boolean} isKo
 */
export function pickTitle(title, takenLower, takenPages, suffix, isKo) {
  const free = (t) => !takenLower.has(t.toLowerCase()) && !takenPages.has(blogPageTitle(t, isKo));
  if (free(title)) return title;
  const base = `${title} — ${suffix}`;
  if (free(base)) return base;
  for (let i = 2; i < 100; i++) { const t = `${base} (${i})`; if (free(t)) return t; }
  return `${base} (${Date.now()})`;
}

const SLUG_PAD = ['vanam', 'linkedin', 'update'];
/** 영문 제목 → slug 바탕(영문 소문자·숫자·하이픈, 3~6단어). @param {string} title */
export function slugBase(title) {
  const words = String(title ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6);
  for (const w of SLUG_PAD) { if (words.length >= 3) break; if (!words.includes(w)) words.push(w); }
  return words.join('-');
}
/** 겹치면 -2, -3 … @param {string} base @param {Set<string>} taken */
export function uniqueSlug(base, taken) {
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  return `${base}-${Date.now()}`;
}
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+){2,6}$/;

// ── 리포스트 표준 문장 ─────────────────────────────────────────────────
export const REPOST_BODY = {
  en: 'VanaM Inc. shared this post on LinkedIn.\n\nThe original post is embedded below — head to LinkedIn for the full update.',
  ko: 'VanaM Inc.가 LinkedIn에 이 게시물을 공유했습니다.\n\n원본 게시물은 아래에 임베드되어 있습니다. 전문은 LinkedIn에서 확인하실 수 있습니다.',
};
/** 원문이 빈 리포스트의 제목 — AI 를 부르지 않는다. @param {string} ymd */
export const repostTitles = (ymd) => { const w = dateWords(ymd); return { en: `Shared on LinkedIn — ${w.en}`, ko: `LinkedIn 공유 — ${w.ko}` }; };

// ── Workers AI ──────────────────────────────────────────────────────────
// 기존 body_ko 의 문체 표본(저장소의 selectusa-summit-2026-thank-you) — 존댓말(합니다체), 고유명사는 원문 표기.
//   번역 메모리 예시(lib/linkedin-tm.js)가 있으면 그 예시가 문체 표본을 겸하므로 이 표본은 넣지 않는다(내용이 겹치지 않게).
//   번역 메모리가 비었을 때(기존 글이 하나도 없는 경우 등)만 쓴다.
const STYLE_SAMPLE = {
  en: 'Thank you SelectUSA, thank you to the judges of Open Tech 1 Session and the Finals, and thank you to everyone who has believed in us!\n\nVanaM Team is only getting started!',
  ko: 'SelectUSA에 감사드리고, 오픈테크 1 세션과 결승의 심사위원 여러분께 감사드리며, 저희를 믿고 응원해주신 모든 분들께 감사드립니다!\n\nVanaM 팀은 이제 시작입니다!',
};

/**
 * 추출 옵션 — Responses 형식(instructions·input·reasoning)에는 넣지 않는다.
 *   2026-12-17 Cloudflare 공식 문서 확인(developers.cloudflare.com/workers-ai/models/gpt-oss-120b/ · sync-input.json):
 *   temperature(0~5, 기본 0.6) · top_p · top_k · seed · max_tokens(기본 256) 는 prompt·messages 형식의 입력 스키마에만 있다.
 *   Responses 형식의 입력 항목은 문서에 없어 이 옵션을 받는지 확인되지 않는다 — 그래서 messages 형식(대체 경로, runAi)에만 쓴다.
 *   · temperature 0.2: 기본 0.6 보다 낮춰 같은 입력에서 표현이 덜 흔들리게. 0(항상 가장 확률 높은 토큰)은 추론 모델이 같은 말을
 *     되풀이하는 쪽으로 빠질 수 있어 피했다.
 *   · seed: 같은 입력이면 같은 추출을 하도록(문서: 재현용 난수 씨앗). 재생성은 안내 문구가 붙어 입력이 달라지므로 같은 답을 되풀이하지 않는다.
 *   · max_tokens 8192: 기본 256 이면 추론 토큰만으로 답이 잘려 JSON 이 깨진다. 실제 쓴 토큰만 과금되므로 넉넉하게 둔다.
 */
export const AI_CHAT_OPTIONS = { temperature: 0.2, seed: 20261217, max_tokens: 8192 };

/**
 * 번역 메모리 예시 → 지시문 묶음(이번 번역 방향의 "원문 → 번역" 쌍). 비면 빈 문자열.
 * @param {{ source: string, translation: string }[]} memory @param {'en' | 'ko'} srcLang
 */
export function formatMemory(memory, srcLang) {
  if (!memory?.length) return '';
  const [from, to] = srcLang === 'ko' ? ['Korean original', 'English translation'] : ['English original', 'Korean translation'];
  return [
    'Reference translations — earlier VanaM posts most similar to this one, with the translations our team published.',
    'Follow their terminology (how technical terms are rendered) and tone in step 1. Do not copy their content into this translation.',
    ...memory.flatMap((m, i) => [`[Example ${i + 1} — ${from}]`, m.source, `[Example ${i + 1} — ${to}]`, m.translation]),
    '[End of reference translations]',
  ].join('\n');
}

/**
 * AI 요청(Responses 형식 — gpt-oss). 번역 1건 + 영/한 제목을 한 번에 받는다(요청당 AI 호출 수를 줄인다).
 * @param {{ source: string, srcLang: 'en' | 'ko', examples: { title: string, title_ko: string }[], memory?: { source: string, translation: string }[], retryNote?: string }} p
 *   examples: 제목 예시 8쌍 · memory: 번역 메모리 예시(이번 방향의 원문 → 번역 — lib/linkedin-tm.js selectTmExamples)
 */
export function buildAiRequest({ source, srcLang, examples, memory = [], retryNote }) {
  const dir = srcLang === 'ko' ? 'Korean → English' : 'English → Korean';
  const ex = examples.slice(0, 8).map((e) => `- EN: ${e.title} | KO: ${e.title_ko}`).join('\n');
  const tm = formatMemory(memory, srcLang);
  const instructions = [
    'You turn a LinkedIn post by VanaM Inc. (a thin-film semiconductor company) into a bilingual blog entry.',
    `1) Translate the post (${dir}). Be faithful: add nothing, omit nothing, keep the paragraph and line-break structure.`,
    '   Keep EXACTLY as written: every number, date, booth number, proper noun (company, event, person, product names), URL, hashtag (#...) and emoji.',
    ...(tm
      ? ['   Korean must use the polite formal style (합니다체, e.g. "~습니다", "~드립니다") as in the reference translations below.']
      : [
        '   Korean must use the polite formal style (합니다체, e.g. "~습니다", "~드립니다") like this sample:',
        `   EN: ${STYLE_SAMPLE.en.replace(/\n/g, ' ')}`,
        `   KO: ${STYLE_SAMPLE.ko.replace(/\n/g, ' ')}`,
      ]),
    '2) Write a short headline in English (Title Case, 3–8 words) and in Korean (short noun phrase) in the style of these existing titles.',
    '   No emoji, no hashtags, no quotes, no trailing period.',
    ex,
    tm,
    retryNote ? `NOTE: ${retryNote}` : '',
    'Answer with ONLY a JSON object: {"title_en": "...", "title_ko": "...", "translation": "..."}',
    `"translation" MUST be written in ${srcLang === 'ko' ? 'English' : 'Korean'} (the target language) — never return the original text unchanged.`,
  ].filter(Boolean).join('\n');
  return { instructions, input: source, reasoning: { effort: 'low' } };
}

/**
 * AI 응답 → 글자. Responses 형식(output[].content[].text · output_text) · chat 형식(choices[0].message.content) ·
 * 예전 형식(response) 모두 받는다.
 * @param {unknown} r
 */
export function extractAiText(r) {
  if (typeof r === 'string') return r;
  if (!r || typeof r !== 'object') return '';
  const o = /** @type {any} */ (r);
  if (typeof o.output_text === 'string' && o.output_text) return o.output_text;
  if (Array.isArray(o.output)) {
    const parts = [];
    for (const item of o.output) {
      if (item?.type && item.type !== 'message') continue; // reasoning 등은 건너뛴다
      for (const c of Array.isArray(item?.content) ? item.content : []) if (typeof c?.text === 'string') parts.push(c.text);
    }
    if (parts.length) return parts.join('');
  }
  const ch = o.choices?.[0]?.message?.content;
  if (typeof ch === 'string') return ch;
  if (typeof o.response === 'string') return o.response;
  if (o.response && typeof o.response === 'object') return JSON.stringify(o.response);
  return '';
}

/**
 * AI 글자 → JSON 객체(코드펜스·앞뒤 설명에 견딘다). 못 읽으면 null.
 * @param {string} text
 */
export function parseAiJson(text) {
  if (typeof text !== 'string' || !text) return null;
  let s = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  s = s.slice(a, b + 1);
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

/**
 * AI 오류에서 로그·D1 에 남길 짧은 코드만 꺼낸다(Workers AI 오류 번호 4자리 · 없으면 오류 이름). 오류 문구 전체는 남기지 않는다.
 * @param {unknown} e
 */
export function aiErrorCode(e) {
  const m = String(/** @type {any} */ (e)?.message ?? '');
  const code = /\b(\d{4})\b/.exec(m)?.[1];
  if (code) return code;
  const name = /** @type {any} */ (e)?.name;
  return typeof name === 'string' && /^[A-Za-z]{1,40}$/.test(name) ? name : 'Error';
}

/** AI 오류가 무료 한도 초과인가(계정 전체 하루 10,000 뉴런). @param {unknown} e */
export function isAiQuotaError(e) {
  const m = String(/** @type {any} */ (e)?.message ?? e ?? '');
  // 무료 일일 한도(오류 코드 4006 · "daily free allocation … neurons")만 — 'max tokens exceeded' 같은 다른 초과는 일반 오류(시도 횟수를 센다)
  return /\b4006\b|daily free allocation|free allocation of [\d,]+ neurons/i.test(m);
}

// ── LinkedIn 대조 ──────────────────────────────────────────────────────
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…', mdash: '—', ndash: '–', middot: '·' };
/** HTML 엔티티 풀기(숫자·자주 쓰는 이름). @param {string} s */
export const decodeEntities = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); try { return String.fromCodePoint(n); } catch { return m; } }
    return ENT[/** @type {keyof typeof ENT} */ (e.toLowerCase())] ?? m;
  });
/**
 * 대조용 정리 — 태그 제거 · 엔티티 풀기 · LinkedIn 이 해시태그 앞에 붙이는 "hashtag" 글자 제거 · 공백 전부 제거 · 소문자.
 * 공백을 통째로 지우는 이유: 페이지는 줄바꿈을 <br>·태그로 나누고 본문은 \n 이라, 공백을 남기면 사이 공백 차이로 어긋난다.
 * @param {string} s
 */
export function normalizeForMatch(s) {
  return decodeEntities(String(s ?? '').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ''))
    .normalize('NFC')
    .replace(/hashtag\s*#/gi, '#')
    .replace(/[\s ​-‍﻿]+/g, '')
    .toLowerCase();
}
/**
 * 대조용 정리(원문 쪽) — 원문은 HTML 이 아니라 평문이다. 태그를 지우거나 엔티티를 풀지 않고 공백·대소문자만 맞춘다.
 *   (2026-12-17 표본 점검: 원문의 "<b>"·"&amp;" 를 태그·엔티티로 처리하면, 그 글자를 이스케이프해 보여 주는 공개 임베드와
 *    어긋나 body_differs 로 보류되다가 3회째 failed 가 됐다.) 페이지 쪽은 normalizeForMatch 그대로.
 * @param {string} s
 */
export function normalizeTextForMatch(s) {
  return String(s ?? '')
    .normalize('NFC')
    .replace(/hashtag\s*#/gi, '#')
    .replace(/[\s ​-‍﻿]+/g, '')
    .toLowerCase();
}
/** 대조 대상 페이지 HTML 의 최대 길이 — 넘는 부분은 보지 않는다(CPU 10ms 안). */
export const EMBED_CHECK_MAX_HTML = 1_000_000;
/**
 * LinkedIn 공개 임베드(https://www.linkedin.com/embed/feed/update/<urn>) 응답 → 대조 결과.
 *   verified: 200 · "VanaM Inc." 와 본문 앞 40자(공백 정리 후)가 페이지에 있다 → 게시 진행
 *   mismatch: 404/410 · 열렸는데 반암 글이 아니거나 본문이 다르다 → 게시하지 않고 pending + 알림
 *   blocked:  999 · 로그인 화면 · 429/403 · 시간 초과·연결 오류 등 확인 불가 → 게시는 진행, 알림에 "LinkedIn 대조 불가"
 * @param {{ status?: number, finalUrl?: string, html?: string, error?: string }} res
 * @param {string} body 정규화한 원문(littleTextToPlain 결과 — 비면 작성자만 본다)
 * @returns {{ result: 'verified' | 'mismatch' | 'blocked', reason: string }}
 */
export function classifyEmbedCheck(res, body) {
  if (res.error) return { result: 'blocked', reason: res.error };
  const st = Number(res.status);
  if (/\/(?:authwall|login|checkpoint|signup|uas\/login)\b/i.test(res.finalUrl ?? '')) return { result: 'blocked', reason: 'login_redirect' };
  if (st === 404 || st === 410) return { result: 'mismatch', reason: `http_${st}` };
  if (st !== 200) return { result: 'blocked', reason: `http_${st || 'unknown'}` };
  const html = String(res.html ?? '').slice(0, EMBED_CHECK_MAX_HTML);
  const page = normalizeForMatch(html);
  if (!page.includes('vanaminc.')) {
    const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? '';
    if (/sign\s*in|log\s*in|login|sign\s*up|join linkedin|로그인/i.test(title)) return { result: 'blocked', reason: 'login_page' };
    return { result: 'mismatch', reason: 'not_vanam' };
  }
  const key = normalizeTextForMatch(body).slice(0, 40);
  if (key && !page.includes(key)) return { result: 'mismatch', reason: 'body_differs' };
  return { result: 'verified', reason: 'ok' };
}

// ── 블로그 JSON ────────────────────────────────────────────────────────
/** 글 주소(원문·임베드 공통). @param {string} urn */
export const postUrlOf = (urn) => `https://www.linkedin.com/feed/update/${urn}/`;
/** 임베드 대조용 주소(collapsed 없이 — 본문 전체가 페이지에 실린다). @param {string} urn */
export const embedCheckUrlOf = (urn) => `https://www.linkedin.com/embed/feed/update/${urn}`;

/**
 * 블로그 JSON 객체 — 기존 53편과 같은 키 순서(title, title_ko, url, category, body, body_ko, excerpt, excerpt_ko,
 * date, published, order, linkedinUrl). 임베드 높이는 넣지 않는다(모든 글 고정값 — lib/linkedin-embed.js).
 * @param {{ urn: string, ts: number, title: string, title_ko: string, body: string, body_ko: string, excerpt: string, excerpt_ko: string }} p
 */
export function buildPostObject(p) {
  const url = postUrlOf(p.urn);
  /** @type {Record<string, unknown>} */
  const o = {
    title: p.title,
    title_ko: p.title_ko,
    url,
    category: 'linkedin',
    body: p.body,
    body_ko: p.body_ko,
    excerpt: p.excerpt,
    excerpt_ko: p.excerpt_ko,
    date: kstDateOf(p.ts),
    published: true,
    order: 0,
    linkedinUrl: url,
  };
  return o;
}
/** 파일 내용 — 기존 파일처럼 2칸 들여쓰기 · 끝 줄바꿈 없음. @param {Record<string, unknown>} o */
export const serializePost = (o) => JSON.stringify(o, null, 2);

/**
 * 원문 + (번역·제목) → 언어별 필드. 한국어 원문이면 KO 칸에 원문, EN 칸에 번역.
 * @param {{ srcLang: 'en' | 'ko', source: string, translation: string, titleEn: string, titleKo: string }} p
 */
export function placeByLanguage({ srcLang, source, translation, titleEn, titleKo }) {
  return srcLang === 'ko'
    ? { body: translation, body_ko: source, title: titleEn, title_ko: titleKo }
    : { body: source, body_ko: translation, title: titleEn, title_ko: titleKo };
}

/** 알림용 한국어 페이지 주소. @param {string} slug */
export const koPageUrl = (slug) => `${SITE}/ko/blog/${slug}/`;

export { MIN_DESC };
