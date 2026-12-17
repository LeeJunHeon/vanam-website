// 블로그 상세 페이지의 요약 표시·검색 설명 계산 — BlogPost.astro 와 자동 게시(api/linkedin/ingest)가 같은 함수를 쓴다.
//   자동 게시는 커밋 전에 이 함수로 "검색 설명 60자 이상"(scripts/check-seo-markup.mjs)을 EN·KO 각각 미리 확인한다.
//   계산을 따로 두면 화면과 검사 결과가 어긋난다 — 그래서 BlogPost.astro 에서 그대로 옮겼다(결과 HTML 동일).
//
// ⚠ .js 이고 meta-clip.js(순수)만 import 한다 — node 테스트가 빌드 없이 확인한다.
import { clipMetaDescription } from './meta-clip.js';

/** 블로그 상세 <title> 접미사(BlogPost.astro). */
export const BLOG_TITLE_SUFFIX = { en: 'VanaM Insight', ko: '반암(VanaM) 인사이트' };
/**
 * 블로그 상세 페이지 <title> — 검색 결과 제목 65자 가드(0253): "제목 | 접미사"가 65자를 넘으면 접미사를 빼고 제목만.
 *   BlogPost.astro 와 자동 게시(api/linkedin/ingest)가 같은 함수를 쓴다 — 자동 게시는 커밋 전에 이 값이 사이트의 다른 블로그 페이지
 *   제목과 겹치지 않게 고른다(scripts/check-page-titles.mjs ③ "사이트맵의 모든 <title> 중복 금지"). 길이는 예전처럼 UTF-16 단위(.length).
 * @param {string} title 그 언어의 글 제목 @param {boolean} isKo
 */
export function blogPageTitle(title, isKo) {
  const withSuffix = `${title} | ${isKo ? BLOG_TITLE_SUFFIX.ko : BLOG_TITLE_SUFFIX.en}`;
  return withSuffix.length <= 65 ? withSuffix : title;
}

/** 검색 설명이 이보다 짧으면 본문으로 보강한다(그래도 짧으면 check-seo-markup 이 실패시킨다). */
export const MIN_DESC = 60;

/**
 * 요약·본문 비교 기준: 마크다운 강조 마커(**, _, `)와 끝 문장부호·말줄임표를 걷어내고 소문자로 맞춘다.
 * 요약은 본문 첫 문장을 잘라 만든 것이라 이 차이만 보정하면 겹침이 잡힌다.
 * @param {string | undefined | null} v
 */
export const cmpKey = (v) =>
  (v ?? '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[…."'’”),\]!?]+$/g, '')
    .trim()
    .toLowerCase();

/**
 * 상세 페이지에서 요약 문단을 보일까 — 본문 첫머리와 겹치면 같은 문장이 두 번 보이므로 숨긴다.
 * @param {string | undefined} excerpt @param {string | undefined} bodyMd
 */
export function showExcerptFor(excerpt, bodyMd) {
  const bodyLead = cmpKey(
    (bodyMd ?? '')
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join(' '),
  );
  const excerptKey = cmpKey(excerpt);
  return excerptKey.length > 0 && !bodyLead.startsWith(excerptKey);
}

/** 마크다운 → 순수 텍스트(검색 설명용). @param {string} md */
export const plainFromMarkdown = (md) =>
  md
    .replace(/```[\s\S]*?```/g, ' ')          // 코드 블록
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')     // 이미지
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')   // 링크 → 링크 텍스트
    .replace(/<[^>]+>/g, ' ')                 // 인라인 HTML
    .split('\n')
    .filter((l) => !l.trim().startsWith('#')) // 제목 줄 제외
    .join(' ')
    .replace(/[*_`~>]/g, '')                  // 강조·인용 마커
    .replace(/\s+/g, ' ')
    .trim();

/**
 * 문장 경계를 우선하고, 없으면 단어 경계에서 자른다.
 * 한국어는 공백이 드물어 단어 경계만 쓰면 조사에서 끊긴다("…여러분의"). 문장 끝을 먼저 찾는다.
 * @param {string} text @param {number} limit
 */
export const clip = (text, limit) => {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  // 마침표·물음표·느낌표로 끝나는 마지막 지점(한도의 절반은 넘어야 너무 짧아지지 않는다)
  let end = -1;
  for (const re of [/[.!?](?=\s|$)/g]) {
    let m;
    while ((m = re.exec(cut))) if (m.index > limit * 0.5) end = m.index + 1;
  }
  if (end > 0) return cut.slice(0, end).trim();
  const sp = cut.lastIndexOf(' ');
  return (sp > limit * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,.;:·—-]+$/, '').trim();
};

/**
 * 메타 설명 자동 보강 (0911c) — 160자 자르기 전의 설명.
 * excerpt 가 없거나 너무 짧으면(이모지 한 줄짜리 제목 복붙이 많다) 검색 결과에 보여줄 문장이 사실상 없다.
 * 그런 글만 본문 첫 문단에서 순수 텍스트를 뽑아 채운다.
 *   ⚠️ 충분히 긴 excerpt 는 손대지 않는다 — 사람이 쓴 요약이 항상 낫다.
 *   ⚠️ 말줄임표(…)는 붙이지 않는다. 스니펫에서 잘릴 때 이중으로 지저분해진다.
 * @param {{ title: string, excerpt?: string, bodyMd?: string, isKo: boolean }} p
 * @returns {string}
 */
export function blogRawDescription({ title, excerpt, bodyMd, isKo }) {
  const DESC_LIMIT = isKo ? 140 : 155;         // 스니펫에 잘리지 않는 길이
  const base = (excerpt ?? '').trim();
  if (base.length >= MIN_DESC) return base;
  const plain = plainFromMarkdown(bodyMd ?? '');
  if (!plain) return base || title;
  // 짧은 excerpt 가 본문 첫머리와 겹치지 않으면 앞에 붙여 문맥을 살린다.
  const lead = clip(plain, DESC_LIMIT);
  if (base && !cmpKey(plain).startsWith(cmpKey(base))) {
    return clip(`${base} ${lead}`, DESC_LIMIT);
  }
  return lead;
}

/**
 * 블로그 상세의 최종 검색 설명(<meta name="description">) — 보강 설명을 160자로 자른다.
 *   최종 길이 보장 — excerpt 를 그대로 내보내는 경로(60자 이상)는 길이 제한이 없어 161자("…" 포함)짜리가 나갔다.
 *   160자를 넘으면 단어 경계에서 자르고 "…" 로 끝낸다(이미 "…" 로 끝나면 겹쳐 붙이지 않는다).
 *   ⚠️ 화면에 보이는 excerpt 문단은 건드리지 않는다 — 여기는 <head> 의 설명만.
 *   BlogPost.astro 는 결과가 비면 제목을 쓴다(description={autoDesc || title}) — 여기서도 같게 돌려준다.
 * @param {{ title: string, excerpt?: string, bodyMd?: string, isKo: boolean }} p
 */
export function blogMetaDescription(p) {
  return clipMetaDescription(blogRawDescription(p), { ellipsis: true }) || p.title;
}
