// 블로그 본문(마크다운) → HTML — BlogPost.astro 가 set:html 로 넣는 유일한 변환 경로.
//
// 왜 따로 두는가: marked 는 sanitize 기능이 없어 본문 속 원시 HTML(<script>, <img onerror=…>)과
//   javascript: 링크를 그대로 내보낸다. 사람이 Keystatic 으로 쓰던 때는 문제가 드러나지 않았지만,
//   LinkedIn 글이 자동으로 들어오기 시작하면(api/linkedin/ingest) 외부 글자가 그대로 페이지에 실린다.
//
// 규칙(마크다운 서식은 지금과 똑같이 — 기존 53개 글의 결과 HTML 은 바뀌지 않는다, 2026-12 dist 비교 확인):
//   · 원시 HTML(블록·인라인)은 태그로 해석하지 않고 글자로 이스케이프한다.
//   · 링크·이미지 주소는 http(s)·mailto·사이트 안 경로(/, #, ./)만 허용한다. 그 밖(javascript:, data:, vbscript: …)은
//     링크를 빼고 글자만 남긴다.
//   · 그 밖의 텍스트 이스케이프는 marked 기본 동작(& < > " ' → 엔티티)을 그대로 쓴다.
//   · 사이트 안을 가리키는 링크·이미지 주소(/technology, https://vanam.co.kr/technology)는 정식 주소(끝 슬래시)로 바꾼다 —
//     src/lib/site-path.js 의 canonicalPath, scripts/check-internal-links.mjs 와 같은 규칙. 자동 게시 글의 원문에 슬래시 없는
//     사이트 주소가 있으면 그 게이트가 Cloudflare 빌드를 실패시킨다(2026-12-17 점검). 기존 글에는 그런 주소가 없어 결과가 같다.
//
// ⚠ .js 이고 marked · site-path.js(의존성 없는 .js)만 import 한다 — node 테스트(scripts/test-blog-markdown.mjs)가 빌드 없이 확인한다.
// ⚠ 전역 marked 설정을 바꾸지 않도록 별도 인스턴스(new Marked)를 쓴다.
import { Marked } from 'marked';
import { canonicalPath } from './site-path.js';

/** HTML 특수문자 이스케이프 — 글자로만 보이게. @param {string} s */
export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 허용하는 링크 주소인가. 공백·제어문자를 걷어낸 뒤 스킴을 본다("java\tscript:" 같은 우회 차단).
 * ⚠ marked 는 주소 속 HTML 엔티티를 풀지 않고 속성에 그대로 쓰는데, 브라우저는 속성값의 엔티티를 푼다.
 *   그래서 "&#106;avascript:" · "javascript&colon;" 처럼 엔티티로 스킴이나 구분자(: / ? #)를 숨기면
 *   여기서는 상대 경로로 보이고 브라우저에서는 javascript: 가 된다(security-guidance 지적, 12-16 재현).
 *   → 쿼리(?) 앞부분에 & 가 하나라도 있으면 거부한다. 정상 주소의 & 는 쿼리 안(?a=1&b=2)에만 나온다.
 * @param {unknown} href
 */
export function isSafeHref(href) {
  if (typeof href !== 'string') return false;
  const q = href.indexOf('?');
  if ((q === -1 ? href : href.slice(0, q)).includes('&')) return false;
  // eslint-disable-next-line no-control-regex
  const h = href.replace(/[\u0000- \u007f-\u009f]/g, '').toLowerCase();
  if (h === '') return false;
  if (/^(?:https?:|mailto:)/.test(h)) return true;
  // 스킴이 없는 상대 경로(/ · # · ./ · ../ · 일반 경로). 콜론이 첫 / ? # 보다 앞에 있으면 스킴으로 본다.
  const colon = h.indexOf(':');
  if (colon === -1) return true;
  const cut = h.search(/[/?#]/);
  return cut !== -1 && cut < colon;
}

const SITE_RE = /^(https?:\/\/(?:www\.)?vanam\.co\.kr)(\/[^]*)?$/i;
/**
 * 사이트 안 주소면 경로를 정식 주소로(끝 슬래시). 절대 주소는 그대로 절대 주소로 두고 경로만 고친다. 그 밖은 그대로.
 * @param {string} href
 */
export function canonicalSiteHref(href) {
  if (typeof href !== 'string') return href;
  const m = SITE_RE.exec(href);
  if (m) return m[2] ? m[1] + canonicalPath(m[2]) : href;
  return canonicalPath(href);
}

const md = new Marked();
md.use({
  walkTokens(token) {
    // 원시 HTML 토큰(블록·인라인 모두 type 'html') — 렌더러가 token.text 를 그대로 내보내므로 미리 이스케이프한다.
    if (token.type === 'html') token.text = escapeHtml(token.text);
    if ((token.type === 'link' || token.type === 'image') && typeof token.href === 'string') token.href = canonicalSiteHref(token.href);
  },
  renderer: {
    link(token) {
      if (isSafeHref(token.href)) return false; // false = marked 기본 렌더러
      return this.parser.parseInline(token.tokens);
    },
    image(token) {
      if (isSafeHref(token.href)) return false;
      return escapeHtml(token.text ?? '');
    },
  },
});

/**
 * 본문 마크다운 → 안전한 HTML(빈 값이면 '').
 * @param {string | undefined | null} source
 * @returns {string}
 */
export function renderBlogMarkdown(source) {
  if (!source) return '';
  return /** @type {string} */ (md.parse(source, { async: false }));
}
