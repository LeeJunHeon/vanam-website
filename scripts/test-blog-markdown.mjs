// scripts/test-blog-markdown.mjs — 블로그 본문 HTML 안전성(src/lib/blog-markdown.js) 테스트
//
//   BlogPost.astro 는 본문을 set:html 로 넣는다. 그 문자열을 만드는 유일한 함수가 renderBlogMarkdown 이다.
//   ① 공격 문자열이 태그·속성으로 해석되지 않고 글자로만 나오는지
//   ② 마크다운 서식(굵게·링크·목록·제목·줄바꿈)은 그대로인지
//   ③ 사람이 검수한 기준 글 53편(EN·KO)의 결과가 marked 기본 변환과 한 글자도 다르지 않은지(기존 화면 불변)
//   ④ 모든 글(자동 게시 포함)의 결과 HTML 에 마크다운 태그·허용 주소만 있고, 사이트 안 주소는 정식 주소(끝 슬래시)인지
// 네트워크 없이 돈다.
import { splitBaseline, loadBlogFiles } from './lib/blog-baseline.mjs';
import { readFileSync } from 'node:fs';
import { marked } from 'marked';
import { renderBlogMarkdown, isSafeHref, escapeHtml, canonicalSiteHref } from '../src/lib/blog-markdown.js';

let total = 0, failed = 0;
function ok(label, cond, detail = '') {
  total++;
  if (!cond) { failed++; console.error(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
}

// 결과 HTML 에 실제 태그/속성으로 살아 있는 위험 요소가 있는가(이스케이프된 글자는 &lt; 로 시작하므로 걸리지 않는다)
const LIVE_DANGER = /<\s*(?:script|img|iframe|svg|object|embed|style|link|meta)\b|<[^>]+\son\w+\s*=|href\s*=\s*["']?\s*(?:javascript|data|vbscript):/i;

// ① 공격 문자열
const ATTACKS = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '"><a href="javascript:alert(1)">',
  '[click](javascript:alert(1))',
  '[click](JaVaScRiPt:alert(1))',
  '[click](java\tscript:alert(1))',
  '![x](javascript:alert(1))',
  '[d](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
  'Hello <svg onload=alert(1)> world',
  '<iframe src="https://evil.example"></iframe>',
  '<a href="https://ok.example" onclick="alert(1)">x</a>',
  '<div>\n\n<script>alert(1)</script>\n\n</div>',
  '<style>body{display:none}</style>',
  // 엔티티로 스킴·구분자를 숨긴 주소(브라우저는 속성값의 엔티티를 푼다)
  '[x](javascript&colon;alert(1))',
  '[x](&#106;avascript:alert(1))',
  '[x](&#x6A;avascript:alert(1))',
  '[x](java&#115;cript:alert(1))',
  '[x](javascript&#58;alert(1))',
  '![a](&#106;avascript:alert(1))',
  '[x](<javascript:alert(1)>)',
  '[x]: javascript:alert(1)\n\n[x]',
];
// 엔티티가 든 주소는 href 로 살아 있으면 안 된다(이스케이프된 글자로만)
const ENTITY_HREF = /<(?:a|img)\b[^>]*(?:href|src)="[^"?]*&/i;
for (const a of ATTACKS) {
  const html = renderBlogMarkdown(a);
  ok(`공격 문자열이 글자로만: ${JSON.stringify(a)}`, !LIVE_DANGER.test(html) && !ENTITY_HREF.test(html), `결과: ${html}`);
}
// 글자로 남는지(사라지지 않고 이스케이프돼 보이는지)
ok('<script> 는 &lt;script&gt; 글자로', renderBlogMarkdown('<script>alert(1)</script>').includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
ok('<img onerror> 는 글자로', renderBlogMarkdown('<img src=x onerror=alert(1)>').includes('&lt;img src=x onerror=alert(1)&gt;'));
ok('"><a href=javascript:> 는 글자로', renderBlogMarkdown('"><a href="javascript:alert(1)">').includes('&quot;&gt;&lt;a href=&quot;javascript:alert(1)&quot;&gt;'));
ok('javascript: 링크는 링크 없이 글자만', renderBlogMarkdown('[click](javascript:alert(1))') === '<p>click</p>\n');

// ② 서식 유지
ok('굵게', renderBlogMarkdown('**Day 1**') === '<p><strong>Day 1</strong></p>\n');
// 문단 안 한 줄짜리 줄바꿈은 결과 HTML 에 \n 으로 남는다 — BlogPost.astro 의 .post-body p { white-space: pre-line } 이 이것을 화면 줄바꿈으로 보인다
ok('줄바꿈: 문단 안 한 줄 줄바꿈은 \\n 그대로(태그를 넣지 않음) · 빈 줄은 문단 나눔', renderBlogMarkdown('🔹 소재: a\n🔹 공정: b\n\n다음 문단') === '<p>🔹 소재: a\n🔹 공정: b</p>\n<p>다음 문단</p>\n');
{
  const astro = readFileSync('src/components/pages/BlogPost.astro', 'utf8');
  ok('줄바꿈: BlogPost.astro 의 .post-body p 에 white-space: pre-line', /\.post-body p \{[^}]*white-space: pre-line;[^}]*\}/.test(astro));
}
ok('https 링크 유지', renderBlogMarkdown('[a](https://example.com/x)') === '<p><a href="https://example.com/x">a</a></p>\n');
// 사이트 안 주소 → 정식 주소(끝 슬래시, site-path.js canonicalPath) — check-internal-links 가 슬래시 없는 내부 링크로 빌드를 멈추지 않게
ok('사이트 링크: 절대 주소·자동 링크·상대 경로 → 끝 슬래시', renderBlogMarkdown('[a](https://vanam.co.kr/x) https://www.vanam.co.kr/ko/blog/y?z=1 [b](/contact#inquiry)') === '<p><a href="https://vanam.co.kr/x/">a</a> <a href="https://www.vanam.co.kr/ko/blog/y/?z=1">https://www.vanam.co.kr/ko/blog/y?z=1</a> <a href="/contact/#inquiry">b</a></p>\n');
ok('사이트 링크: 서버 경로·파일·첫 화면·외부 주소는 그대로', renderBlogMarkdown('[a](/order/lookup) [b](/llms.txt) [c](https://vanam.co.kr) [d](https://vanam.co.kr.evil.com/x)') === '<p><a href="/order/lookup">a</a> <a href="/llms.txt">b</a> <a href="https://vanam.co.kr">c</a> <a href="https://vanam.co.kr.evil.com/x">d</a></p>\n');
ok('mailto·상대 경로 유지', isSafeHref('mailto:a@b.c') && isSafeHref('/ko/news/') && isSafeHref('#top') && isSafeHref('./a') && isSafeHref('a/b:c'));
ok('위험 스킴 거부', !isSafeHref('javascript:x') && !isSafeHref(' javascript:x') && !isSafeHref('data:x') && !isSafeHref('vbscript:x') && !isSafeHref(''));
ok('엔티티로 숨긴 스킴 거부', !isSafeHref('&#106;avascript:x') && !isSafeHref('javascript&colon;x') && !isSafeHref('javascript&#58;x') && !isSafeHref('a&#47;b'));
ok('쿼리 안의 & 는 허용', isSafeHref('https://vanam.co.kr/x?a=1&b=2') && isSafeHref('/ko/news/?a=1&amp;b=2'));
ok('목록·제목·문단', renderBlogMarkdown('## H\n\n- a\n- b\n\np') === marked.parse('## H\n\n- a\n- b\n\np'));
ok('& 는 한 번만 이스케이프', renderBlogMarkdown('R&D') === '<p>R&amp;D</p>\n');
ok('escapeHtml', escapeHtml(`<a href="x">'&`) === '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
ok('빈 값', renderBlogMarkdown('') === '' && renderBlogMarkdown(undefined) === '' && renderBlogMarkdown(null) === '');

// ③ 기존 글 불변 — 사람이 검수한 기준 글(53편, scripts/lib/blog-baseline.mjs)은 marked 기본 변환과 한 글자도 다르지 않다.
//   자동 게시 글은 원문에 "<b>"·"<3"·javascript: 링크가 그대로 올 수 있고, 그때 안전 변환이 marked 와 다른 것이 정상이다
//   (2026-12-17 표본 점검). 그래서 ③ 은 기준 글로 한정하고, 모든 글에는 ④ 안전 불변식을 건다.
const { baseline, missing } = splitBaseline(loadBlogFiles());
ok('기준 글이 모두 있다(회귀 범위가 조용히 줄지 않게)', missing.length === 0, missing.join(', '));
let posts = 0;
for (const { slug, data: d } of baseline) {
  for (const k of ['body', 'body_ko']) {
    if (!d[k]) continue;
    posts++;
    const a = renderBlogMarkdown(d[k]);
    const b = marked.parse(d[k]);
    ok(`${slug}.json ${k}: 기존 변환과 같다`, a === b, a === b ? '' : `차이 시작: ${[...a].findIndex((c, i) => c !== b[i])}`);
  }
}

// ④ 모든 글(자동 게시 포함) — 결과 HTML 에 마크다운이 만드는 태그만 있고, on* 속성이 없고, 링크·그림 주소는 허용 주소뿐이다.
const MD_TAGS = new Set(['p', 'a', 'strong', 'em', 'del', 'code', 'pre', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'hr', 'br', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input']);
/** @param {string} html */
function unsafeParts(html) {
  const bad = [];
  for (const m of html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g)) {
    const [, name, attrs] = m;
    if (!MD_TAGS.has(name.toLowerCase())) bad.push(`태그 ${name}`);
    if (/\son[a-z]+\s*=/i.test(attrs)) bad.push(`on* 속성 ${name}`);
    for (const a of attrs.matchAll(/\s(href|src)="([^"]*)"/g)) {
      if (!isSafeHref(a[2])) bad.push(`${a[1]}=${a[2]}`);
      else if (canonicalSiteHref(a[2].replace(/&amp;/g, '&')) !== a[2].replace(/&amp;/g, '&')) bad.push(`정식 주소 아님 ${a[1]}=${a[2]}`);
    }
  }
  return bad;
}
ok('④ 불변식 자체 확인: 원시 태그·위험 링크·슬래시 없는 사이트 주소는 잡는다', unsafeParts('<p><script>x</script><a href="javascript:x">y</a><img src="x" onerror="y"><a href="/technology">t</a></p>').length === 5);
let all = 0;
for (const { slug, data: d } of loadBlogFiles()) {
  for (const k of ['body', 'body_ko']) {
    if (!d[k]) continue;
    all++;
    const bad = unsafeParts(renderBlogMarkdown(d[k]));
    ok(`${slug}.json ${k}: 마크다운 태그·허용 주소만`, bad.length === 0, bad.join(', '));
  }
}

if (failed) {
  console.error(`\n블로그 본문 HTML 안전성 테스트 실패 — ${failed}/${total}건.`);
  process.exit(1);
}
console.log(`✓ 블로그 본문 HTML 안전성 — ${total}건 통과 (공격 문자열 ${ATTACKS.length}종 글자로만 · 서식 유지 · 기준 본문 ${posts}개 결과 동일 · 전체 본문 ${all}개 안전)`);
