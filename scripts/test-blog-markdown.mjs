// scripts/test-blog-markdown.mjs — 블로그 본문 HTML 안전성(src/lib/blog-markdown.js) 테스트
//
//   BlogPost.astro 는 본문을 set:html 로 넣는다. 그 문자열을 만드는 유일한 함수가 renderBlogMarkdown 이다.
//   ① 공격 문자열이 태그·속성으로 해석되지 않고 글자로만 나오는지
//   ② 마크다운 서식(굵게·링크·목록·제목·줄바꿈)은 그대로인지
//   ③ 실제 블로그 JSON 53편(EN·KO)의 결과가 marked 기본 변환과 한 글자도 다르지 않은지(기존 화면 불변)
// 네트워크 없이 돈다.
import { readFileSync, readdirSync } from 'node:fs';
import { marked } from 'marked';
import { renderBlogMarkdown, isSafeHref, escapeHtml } from '../src/lib/blog-markdown.js';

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
ok('https 링크 유지', renderBlogMarkdown('[a](https://vanam.co.kr/x)') === '<p><a href="https://vanam.co.kr/x">a</a></p>\n');
ok('mailto·상대 경로 유지', isSafeHref('mailto:a@b.c') && isSafeHref('/ko/news/') && isSafeHref('#top') && isSafeHref('./a') && isSafeHref('a/b:c'));
ok('위험 스킴 거부', !isSafeHref('javascript:x') && !isSafeHref(' javascript:x') && !isSafeHref('data:x') && !isSafeHref('vbscript:x') && !isSafeHref(''));
ok('엔티티로 숨긴 스킴 거부', !isSafeHref('&#106;avascript:x') && !isSafeHref('javascript&colon;x') && !isSafeHref('javascript&#58;x') && !isSafeHref('a&#47;b'));
ok('쿼리 안의 & 는 허용', isSafeHref('https://vanam.co.kr/x?a=1&b=2') && isSafeHref('/ko/news/?a=1&amp;b=2'));
ok('목록·제목·문단', renderBlogMarkdown('## H\n\n- a\n- b\n\np') === marked.parse('## H\n\n- a\n- b\n\np'));
ok('& 는 한 번만 이스케이프', renderBlogMarkdown('R&D') === '<p>R&amp;D</p>\n');
ok('escapeHtml', escapeHtml(`<a href="x">'&`) === '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
ok('빈 값', renderBlogMarkdown('') === '' && renderBlogMarkdown(undefined) === '' && renderBlogMarkdown(null) === '');

// ③ 기존 글 불변
const dir = 'src/content/blog';
let posts = 0;
for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
  const d = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
  for (const k of ['body', 'body_ko']) {
    if (!d[k]) continue;
    posts++;
    const a = renderBlogMarkdown(d[k]);
    const b = marked.parse(d[k]);
    ok(`${f} ${k}: 기존 변환과 같다`, a === b, a === b ? '' : `차이 시작: ${[...a].findIndex((c, i) => c !== b[i])}`);
  }
}

if (failed) {
  console.error(`\n블로그 본문 HTML 안전성 테스트 실패 — ${failed}/${total}건.`);
  process.exit(1);
}
console.log(`✓ 블로그 본문 HTML 안전성 — ${total}건 통과 (공격 문자열 ${ATTACKS.length}종 글자로만 · 서식 유지 · 기존 본문 ${posts}개 결과 동일)`);
