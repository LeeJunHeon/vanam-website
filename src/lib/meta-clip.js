// 메타 설명 길이 한도와 자르기 — meta-descriptions.ts(소재·제품 설명)와 blog-meta.js(블로그 설명)가 같이 쓴다.
// ⚠ .js 이고 다른 모듈을 import 하지 않는다 — node 테스트(scripts/test-linkedin-ingest.mjs)가 빌드 없이 확인한다.
//   (12-16 meta-descriptions.ts 에서 내용 그대로 옮김)

/** 메타 설명 길이 한도(코드포인트). Bing 웹마스터가 이보다 길면 "설명이 너무 깁니다"로 표시한다. */
export const META_DESC_LIMIT = 160;

/**
 * 메타 설명을 한도(기본 160자, 코드포인트 기준) 이하로 줄인다. 한도 이하면 그대로 돌려준다.
 *   - 기본: 문장 경계 우선("마침표 + 공백" 또는 문장 끝 — 'Al₂O₃.'·'2.53' 같은 화학식·소수점에 걸리지 않는다),
 *           한도 안에 문장 끝이 없으면 단어 경계.
 *   - ellipsis: true → 단어 경계에서 자르고 끝에 "…" 를 붙인다(이미 "…" 로 끝나면 겹쳐 붙이지 않는다). 블로그 요약용.
 * @param {string} text
 * @param {{ limit?: number, ellipsis?: boolean }} [opts]
 * @returns {string}
 */
export function clipMetaDescription(text, opts = {}) {
  const limit = opts.limit ?? META_DESC_LIMIT;
  const chars = [...text.trim()];
  if (chars.length <= limit) return chars.join('');

  const wordCut = (/** @type {number} */ room) => {
    // room+1 번째 글자가 공백이면 room 글자가 통째로 단어 경계다.
    const cut = chars.slice(0, room).join('');
    if (/\s/.test(chars[room] ?? '')) return cut;
    const sp = cut.search(/\s\S*$/);
    return sp > 0 ? cut.slice(0, sp) : cut;
  };
  const tidy = (/** @type {string} */ s) => s.replace(/[\s,;:·—–…-]+$/u, '');

  if (opts.ellipsis) return `${tidy(wordCut(limit - 1)).replace(/\.+$/, '')}…`;

  // 한도 안에서 끝나는 마지막 문장 경계
  const window = chars.slice(0, limit + 1).join('');
  let end = -1;
  for (const hit of window.matchAll(/[.!?](?=\s)/g)) end = hit.index + 1;
  if (end > 0) return window.slice(0, end).trim();
  return tidy(wordCut(limit));
}

