// LinkedIn 자동 게시 — 번역 메모리(기존 블로그 글의 원문·번역 쌍에서 새 글과 가장 비슷한 글을 골라 AI 에 예시로 준다).
//
// 왜: 같은 글을 두 번 시험 번역했더니 "박막" / "얇은 필름"으로 갈렸다(2026-12-17 운영 ?dry=1, urn:li:share:7492381541113769985).
//   지시문의 예시가 문체 표본 1편·제목 8쌍뿐이라 용어를 붙잡아 줄 것이 없었다. 비슷한 기존 번역을 예시로 주는 방식
//   (fuzzy-match few-shot)이 예시 없음·무작위 예시보다 일관성과 용어 준수가 좋다(Moslem et al. 2023, arXiv:2301.13294).
//   손으로 관리하는 용어집은 두지 않는다 — 기존 번역(2026-12-17 기준 사람이 옮긴 53편)이 곧 용어집이다(새 글이 쌓이면 저절로 늘어난다).
//   자동 게시 글도 쌓이므로, 용어 검사(termsOk — 박막)를 통과하지 못한 쌍은 넣지 않는다 — '용어만 어긋남'으로 AI 번역을 그대로 게시한 글이
//   사람이 고치기 전에 다음 글의 예시가 되어 틀린 용어를 가르치지 않게. 원문을 번역 칸에 넣은 글은 두 본문이 같아 이미 빠진다.
//
// 어떻게:
//   · 빌드 때(astro.config.mjs 의 가상 모듈 virtual:vanam-translation-memory) buildTmRows 가 src/content/blog/*.json 에서
//     body·body_ko 와 미리 토큰화한 결과를 뽑아 Worker 번들에 넣는다 — Workers Free 요청당 CPU 10ms 라 요청 때는 새 글만 토큰화한다.
//   · 요청 때 selectTmExamples 가 원문 언어 쪽 본문끼리 어휘 겹침(단어·해시태그 · 한글은 두 글자 묶음)으로 점수를 매겨 k편을 고른다.
//     결정적이다(같은 입력 → 같은 예시) · 추가 AI 호출 없음 · 동점은 최근 글 → slug 순.
//
// ⚠ .js 이고 순수 모듈만 import 한다 — astro.config.mjs(빌드, node)·Worker·node 테스트(scripts/test-linkedin-ingest.mjs)가 같은 함수를 쓴다.
import { linkedInUrnOf } from './linkedin-embed.js';
import { REPOST_BODY, termsOk } from './linkedin-ingest.js';

/**
 * 예시 편수 · 예시 본문 합계 상한(원문 + 번역, 글자) — 값의 근거(2026-12-17, 기존 53편):
 *   쌍 하나(영어 + 한국어 본문)의 길이는 중앙값 781자 · 평균 약 870자 · 최대 2,548자.
 *   k = 3 이면 보통 2,500자 안팎이라 지시문이 지금(약 2천 자)의 두 배 남짓이 된다. 1편은 우연한 표기 하나에 끌려가기 쉽고,
 *   5편 이상은 입력 토큰(무료 한도 — 계정 하루 10,000 뉴런, ERP 챗봇과 공유)만 늘고 덜 비슷한 글이 섞인다.
 *   6,000자는 가장 긴 쌍 3개(2,548 + 2,189 + 1,980 = 6,717자)가 함께 뽑히는 최악의 경우만 자르는 값이다 —
 *   넘치는 글은 건너뛰고 다음 후보를 본다(53편 회귀에서 항상 3편이 상한 안에서 골라진다).
 */
export const TM_K = 3;
export const TM_MAX_CHARS = 6000;
/** 빌드 때 번역 메모리가 이보다 적으면 빌드를 멈춘다(경로가 바뀌었거나 판정이 어긋나 예시가 조용히 사라지는 것을 막는다 — 지금 53편). */
export const TM_MIN_ROWS = 10;

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * 어휘 겹침용 토큰(중복 없음 · 정렬) — URL 은 뺀다.
 *   해시태그 → '#태그'(소문자) · 영어·숫자 → 3글자 이상 단어(숫자는 2자리 이상 — 연도·부스 번호) · 한글 → 두 글자 묶음
 *   (조사가 붙어도 겹치게: "박막이"·"박막을" → "박막"). 해시태그 안의 글자는 단어로 다시 세지 않는다.
 * @param {string} text
 * @returns {string[]}
 */
export function tmTokens(text) {
  const out = new Set();
  let s = String(text ?? '').normalize('NFC').toLowerCase().replace(/https?:\/\/\S+|www\.\S+/g, ' ');
  s = s.replace(/#([\p{L}\p{N}_]+)/gu, (_m, tag) => { out.add(`#${tag}`); return ' '; });
  for (const m of s.matchAll(/[a-z][a-z0-9]{2,}|\d{2,}/g)) out.add(m[0]);
  for (const m of s.matchAll(/[가-힣]{2,}/g)) for (let i = 0; i + 1 < m[0].length; i++) out.add(m[0].slice(i, i + 2));
  return [...out].sort();
}

/**
 * 번역 메모리에 넣을 글인가 — body·body_ko 가 모두 있고 서로 다르며, 리포스트 표준 문장(REPOST_BODY) 글이 아니고,
 * 핵심 용어(thin film ↔ 박막)가 양방향 모두 맞는다.
 * @param {{ body?: unknown, body_ko?: unknown }} d
 */
export function isTmEligible(d) {
  const en = typeof d?.body === 'string' ? squash(d.body) : '';
  const ko = typeof d?.body_ko === 'string' ? squash(d.body_ko) : '';
  if (!en || !ko || en === ko) return false;
  if (en === squash(REPOST_BODY.en) || ko === squash(REPOST_BODY.ko)) return false;
  return termsOk(en, ko, 'en') && termsOk(ko, en, 'ko');
}

/**
 * @typedef {{ slug: string, ids: string[], date: string, en: string, ko: string, ten: string[], tko: string[] }} TmRow
 *   ids: LinkedIn 번호(url·linkedinUrl — 같은 글을 예시에서 빼는 데 쓴다) · ten/tko: 미리 만든 토큰
 */
/**
 * 빌드 때 — 블로그 JSON 목록 → 번역 메모리 행(최근 글 먼저 · 같은 날은 slug 순).
 * @param {{ slug: string, data: Record<string, unknown> }[]} files
 * @returns {TmRow[]}
 */
export function buildTmRows(files) {
  const s = (v) => (typeof v === 'string' ? v : '');
  return files
    .filter((f) => isTmEligible(f.data))
    .map(({ slug, data }) => ({
      slug,
      ids: [...new Set([linkedInUrnOf(s(data.url))?.id, linkedInUrnOf(s(data.linkedinUrl))?.id].filter(Boolean))].map(String),
      date: s(data.date),
      en: s(data.body).trim(),
      ko: s(data.body_ko).trim(),
      ten: tmTokens(s(data.body)),
      tko: tmTokens(s(data.body_ko)),
    }))
    .sort(byRecent);
}
/** 최근 글 먼저 · 같은 날은 slug 순(결정적). @param {{ date: string, slug: string }} a @param {{ date: string, slug: string }} b */
const byRecent = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

// 문서 빈도(언어별) — 행 목록마다 한 번만 센다(Worker 인스턴스가 살아 있는 동안 재사용).
/** @type {WeakMap<TmRow[], { en: Map<string, number>, ko: Map<string, number> }>} */
const DF_CACHE = new WeakMap();
/** @param {TmRow[]} rows */
function docFreq(rows) {
  let df = DF_CACHE.get(rows);
  if (df) return df;
  df = { en: new Map(), ko: new Map() };
  for (const r of rows) {
    for (const t of r.ten) df.en.set(t, (df.en.get(t) ?? 0) + 1);
    for (const t of r.tko) df.ko.set(t, (df.ko.get(t) ?? 0) + 1);
  }
  DF_CACHE.set(rows, df);
  return df;
}

/**
 * 새 글과 가장 비슷한 기존 글 k편(원문 언어 쪽 본문끼리 비교).
 *   점수 = Σ(겹친 토큰의 idf = ln(1 + N/df)) / √(기존 글 토큰 수) — 흔한 말(the·VanaM·합니다)은 가볍게, 긴 글이 겹침 수로만 이기지 않게.
 *   정렬: 점수 → 최근 글 → slug. 겹침이 전혀 없으면 점수가 모두 0 이라 그대로 최근 글 순이 된다.
 *   예시 본문 합계(원문 + 번역)가 maxChars 를 넘는 글은 건너뛰고 다음 후보를 본다.
 *   같은 글(LinkedIn 번호가 같거나 slug 가 같음)은 뺀다.
 * @param {TmRow[]} rows
 * @param {{ source: string, srcLang: 'en' | 'ko', excludeIds?: Iterable<string>, excludeSlugs?: Iterable<string>, k?: number, maxChars?: number }} p
 * @returns {{ examples: { slug: string, source: string, translation: string, score: number }[], chars: number, fallback: boolean }}
 *   fallback: 겹침이 전혀 없어 최근 글로 대신했다
 */
export function selectTmExamples(rows0, { source, srcLang, excludeIds = [], excludeSlugs = [], k = TM_K, maxChars = TM_MAX_CHARS }) {
  const rows = rows0 ?? [];
  const exIds = new Set([...excludeIds].map(String));
  const exSlugs = new Set(excludeSlugs);
  const pool = rows.filter((r) => !exSlugs.has(r.slug) && !r.ids.some((id) => exIds.has(id)));
  const key = srcLang === 'ko' ? 'tko' : 'ten';
  const df = docFreq(rows)[srcLang === 'ko' ? 'ko' : 'en'];
  const n = rows.length;
  const q = new Set(tmTokens(source));
  const scored = pool.map((r) => {
    let s = 0;
    for (const t of r[key]) if (q.has(t)) s += Math.log(1 + n / (df.get(t) ?? 1));
    return { r, score: r[key].length ? s / Math.sqrt(r[key].length) : 0 };
  });
  scored.sort((a, b) => b.score - a.score || byRecent(a.r, b.r));
  const examples = [];
  let chars = 0;
  for (const { r, score } of scored) {
    if (examples.length >= k) break;
    const len = r.en.length + r.ko.length;
    if (chars + len > maxChars) continue;
    chars += len;
    examples.push(srcLang === 'ko'
      ? { slug: r.slug, source: r.ko, translation: r.en, score }
      : { slug: r.slug, source: r.en, translation: r.ko, score });
  }
  return { examples, chars, fallback: scored.length > 0 && scored.every((x) => x.score === 0) };
}
