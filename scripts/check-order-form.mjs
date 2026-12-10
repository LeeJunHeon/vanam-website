// scripts/check-order-form.mjs — 박막 주문서 게이트 (2026-12-10, 홈페이지 개선안 3번) · npm run verify 맨 끝 · 빌드 결과를 읽는다.
//
// 왜 있는가: 제품 분류 4곳(/product/oxides|nitrides|metals|multilayers/, EN·KO)이 저마다 갖던 견적 폼을
// 박막 주문서 한 페이지(/product/thin-film/)로 합쳤다. 그 통합이 조용히 풀리는 경우를 막는다 —
// 옛 상세 페이지가 다시 생기거나, 옛 주소로 가는 링크가 남거나(301 한 번 더), 301 규칙이 빠지거나,
// 들어오는 길(홈 버튼·문의 링크·제품 카드·/request 바로가기)이 다른 곳을 가리키거나, 폼 머리 안내 줄이 사라지는 것.
// 납기·배송 안내 줄은 FAQ F06·F08 이 "상품 페이지에 … 안내되어 있다"고 쓰는 근거라 반드시 있어야 한다.
//
// 값의 출처: src/lib/order-form.js(주소·접수 기록 값) · src/data/site.json(화면 문구). 이 스크립트에 문자열을 다시 적지 않는다.
//
//   ① 박막 주문서(EN·KO): 페이지 있음 · h1 정확히 1개 = quote.form.orderFormTitle ·
//      안내 표 dl#quote-notes — 이름(dt) 3개가 순서대로 [quote.form.moqLabel, shop.leadTimeLabel, shop.shippingLabel] ·
//      값 #quote-moq = quote.form.moqValue · #quote-lead-time = quote.form.leadTime · #quote-shipping-note = shop.shippingNote ·
//      #quote-form 의 data-product = ORDER_FORM_SKU · data-product-name = ORDER_FORM_NAME · section#quote 있음
//   ② MERGED_PRODUCT_PAGES 4곳(EN·KO 8개)의 페이지가 빌드 결과에 없고 사이트맵에도 없다
//   ③ public/_redirects 와 dist/client/_redirects 양쪽에 그 8개 주소 × 끝 슬래시 유무 = 16줄이
//      정확히 "<박막 주문서 주소(끝 슬래시)> 301" 로 걸려 있다(같은 소스의 규칙은 하나뿐)
//   ④ 빌드된 모든 HTML 에 그 8개 주소를 가리키는 문자열(상대 · https://vanam.co.kr 절대)이 없다
//   ⑤ 들어오는 길: 홈(EN·KO)의 heroCtaQuote 버튼 · 문의 페이지의 introCta 링크 · 제품 목록에서 박막 주문서로 가는 카드 4개 ·
//      /request/ 안의 두 주소(한국어·영문)가 박막 주문서다
// 사용: node scripts/check-order-form.mjs   (npm run build 뒤)
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORDER_FORM_SKU, ORDER_FORM_PATH, ORDER_FORM_NAME, MERGED_PRODUCT_PAGES } from '../src/lib/order-form.js';
import { localePath } from '../src/lib/site-path.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'dist/client');
const SITE = 'https://vanam.co.kr';
const site = JSON.parse(readFileSync(join(ROOT, 'src/data/site.json'), 'utf8'));
const LOCALES = ['en', 'ko'];

const errs = [];
const fail = (msg) => errs.push(msg);
const decode = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'")
  .replace(/&middot;/g, '·').replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&');
const text = (inner) => decode(inner.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
/** 경로('/ko/product/thin-film/') → dist 의 index.html */
const fileOf = (p) => join(DIST, p.replace(/^\//, ''), 'index.html');
const readPage = (p) => { const f = fileOf(p); if (!existsSync(f)) { fail(`${p}: 빌드 결과에 없다`); return null; } return readFileSync(f, 'utf8'); };
/** id 로 여는 태그 */
const openTag = (html, id) => new RegExp(`<[a-z0-9]+\\b[^>]*\\bid="${id}"[^>]*>`, 'i').exec(html)?.[0] ?? null;
/** id 를 가진 요소의 글자(같은 태그 이름으로 닫히는 첫 지점까지 — 안내 표의 값은 중첩 없는 <dd>) */
const textOfId = (html, id) => {
  const m = new RegExp(`<([a-z0-9]+)\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</\\1>`, 'i').exec(html);
  return m ? text(m[2]) : null;
};
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`, 'i').exec(tag ?? ''); return m ? decode(m[1]) : null; };
/** 모든 <a> — [href, 글자] */
const anchors = (html) => [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].map((m) => ({ href: attr(m[1], 'href'), label: text(m[2]) }));

if (!existsSync(DIST)) {
  console.error('✗ check-order-form — dist/client 가 없다. npm run build 뒤에 실행하세요');
  process.exit(1);
}

const orderHref = Object.fromEntries(LOCALES.map((l) => [l, localePath(l, ORDER_FORM_PATH)]));
// 옛 주소 8개 — 끝 슬래시 있는 정식 형태
const OLD = LOCALES.flatMap((l) => MERGED_PRODUCT_PAGES.map((id) => ({ locale: l, path: localePath(l, `/product/${id}`) })));

// ① 박막 주문서
for (const l of LOCALES) {
  const p = orderHref[l];
  const html = readPage(p);
  if (!html) continue;
  const q = site[l].quote.form;
  const shop = site[l].shop;
  const h1s = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => text(m[1]));
  if (h1s.length !== 1) fail(`${p}: h1 이 ${h1s.length}개(1개여야 한다) — ${JSON.stringify(h1s)}`);
  else if (h1s[0] !== q.orderFormTitle) fail(`${p}: h1 "${h1s[0]}" ≠ quote.form.orderFormTitle "${q.orderFormTitle}"`);
  for (const [id, want, key] of [
    ['quote-moq', q.moqValue, 'quote.form.moqValue'],
    ['quote-lead-time', q.leadTime, 'quote.form.leadTime'],
    ['quote-shipping-note', shop.shippingNote, 'shop.shippingNote'],
  ]) {
    const got = textOfId(html, id);
    if (got === null) fail(`${p}: #${id} 가 없다(${key})`);
    else if (got !== want) fail(`${p}: #${id} "${got}" ≠ ${key} "${want}"`);
  }
  // 안내 표의 이름(dt) — 순서까지 같아야 한다
  {
    const dl = /<dl\b[^>]*\bid="quote-notes"[^>]*>([\s\S]*?)<\/dl>/i.exec(html);
    const wantLabels = [q.moqLabel, shop.leadTimeLabel, shop.shippingLabel];
    if (!dl) fail(`${p}: dl#quote-notes 가 없다`);
    else {
      const got = [...dl[1].matchAll(/<dt\b[^>]*>([\s\S]*?)<\/dt>/gi)].map((m) => text(m[1]));
      if (JSON.stringify(got) !== JSON.stringify(wantLabels)) fail(`${p}: dl#quote-notes 이름 ${JSON.stringify(got)} ≠ ${JSON.stringify(wantLabels)}(quote.form.moqLabel · shop.leadTimeLabel · shop.shippingLabel)`);
    }
  }
  const form = openTag(html, 'quote-form');
  if (!form) fail(`${p}: #quote-form 이 없다`);
  else {
    if (attr(form, 'data-product') !== ORDER_FORM_SKU) fail(`${p}: #quote-form data-product "${attr(form, 'data-product')}" ≠ ORDER_FORM_SKU "${ORDER_FORM_SKU}"`);
    if (attr(form, 'data-product-name') !== ORDER_FORM_NAME[l]) fail(`${p}: #quote-form data-product-name "${attr(form, 'data-product-name')}" ≠ ORDER_FORM_NAME.${l} "${ORDER_FORM_NAME[l]}"`);
  }
  const sec = openTag(html, 'quote');
  if (!sec || !/^<section\b/i.test(sec)) fail(`${p}: section#quote 가 없다`);
}

// ② 옛 상세 페이지 없음 · 사이트맵에 없음
{
  const sitemaps = readdirSync(DIST).filter((f) => /^sitemap.*\.xml$/.test(f));
  if (!sitemaps.length) fail('dist/client 에 사이트맵(sitemap*.xml)이 없다');
  const locs = new Set(sitemaps.flatMap((f) => [...readFileSync(join(DIST, f), 'utf8').matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1])));
  for (const o of OLD) {
    if (existsSync(fileOf(o.path))) fail(`${o.path}: 합쳐진 제품 분류 페이지가 빌드 결과에 있다`);
    if (locs.has(SITE + o.path) || locs.has(SITE + o.path.replace(/\/$/, ''))) fail(`${o.path}: 사이트맵에 있다`);
  }
}

// ③ 301 규칙 16줄 — 원본과 빌드 결과 양쪽
for (const [label, file] of [['public/_redirects', join(ROOT, 'public/_redirects')], ['dist/client/_redirects', join(DIST, '_redirects')]]) {
  if (!existsSync(file)) { fail(`${label}: 파일이 없다`); continue; }
  const rules = readFileSync(file, 'utf8').split('\n')
    .map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split(/\s+/));
  for (const o of OLD) {
    for (const src of [o.path, o.path.replace(/\/$/, '')]) {
      const hit = rules.filter((r) => r[0] === src);
      const want = [src, orderHref[o.locale], '301'];
      if (hit.length !== 1) fail(`${label}: "${src}" 규칙이 ${hit.length}줄(1줄이어야 한다)`);
      else if (hit[0].join(' ') !== want.join(' ')) fail(`${label}: "${hit[0].join(' ')}" ≠ "${want.join(' ')}"`);
    }
  }
}

// ④ 빌드된 HTML 에 옛 주소를 가리키는 문자열 없음
let htmlCount = 0;
{
  const ids = MERGED_PRODUCT_PAGES.join('|');
  // 상대(/product/oxides · /ko/product/oxides)와 절대(https://vanam.co.kr/…) 모두 '/product/<id>' 를 품는다 — 뒤가 경로의 끝이어야 한다
  const re = new RegExp(`(?:${SITE.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')})?(?:/ko)?/product/(?:${ids})(?=[/"'?#\\s<&)\\\\]|$)`, 'g');
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.html') ? [join(dir, e.name)] : []);
  for (const f of walk(DIST)) {
    htmlCount++;
    const hits = [...new Set([...readFileSync(f, 'utf8').matchAll(re)].map((m) => m[0]))];
    if (hits.length) fail(`${f.slice(ROOT.length)}: 합쳐진 제품 분류 주소가 남아 있다 → ${hits.join(', ')}`);
  }
}

// ⑤ 들어오는 길
for (const l of LOCALES) {
  const want = orderHref[l];
  const base = l === 'ko' ? '/ko' : '';
  // 홈 [공정 의뢰] 버튼
  {
    const p = `${base}/`; const html = readPage(p);
    if (html) {
      const label = site[l].home.heroCtaQuote;
      const a = anchors(html).filter((x) => x.label === label);
      if (!a.length) fail(`${p}: "${label}"(home.heroCtaQuote) 버튼이 없다`);
      for (const x of a) if (x.href !== want) fail(`${p}: "${label}" 버튼 href "${x.href}" ≠ ${want}`);
    }
  }
  // 문의 페이지 '견적 및 공정 의뢰' 링크
  {
    const p = `${base}/contact/`; const html = readPage(p);
    if (html) {
      const label = site[l].contact.introCta;
      const a = anchors(html).filter((x) => x.label === label);
      if (!a.length) fail(`${p}: "${label}"(contact.introCta) 링크가 없다`);
      for (const x of a) if (x.href !== want) fail(`${p}: "${label}" 링크 href "${x.href}" ≠ ${want}`);
    }
  }
  // 제품 목록 — 박막 주문서로 가는 카드 4개(합쳐진 제품 분류 수)
  {
    const p = `${base}/product/`; const html = readPage(p);
    if (html) {
      const cards = html.split('<article').slice(1);
      const n = cards.filter((c) => anchors(c).some((x) => x.href === want)).length;
      if (n !== MERGED_PRODUCT_PAGES.length) fail(`${p}: 박막 주문서(${want})로 가는 카드가 ${n}개(${MERGED_PRODUCT_PAGES.length}개여야 한다)`);
    }
  }
}
// /request/ 바로가기 — 두 언어 주소(본문 링크)가 박막 주문서
{
  const p = '/request/'; const html = readPage(p);
  if (html) {
    const hrefs = anchors(html).map((x) => x.href);
    for (const l of LOCALES) if (!hrefs.includes(orderHref[l])) fail(`${p}: 박막 주문서(${orderHref[l]}) 링크가 없다 — 본문 링크 ${JSON.stringify(hrefs)}`);
    const other = hrefs.filter((h) => !LOCALES.some((l) => orderHref[l] === h));
    if (other.length) fail(`${p}: 박막 주문서가 아닌 링크가 있다 → ${other.join(', ')}`);
  }
}

if (errs.length) {
  for (const e of errs) console.error(`  ✗ ${e}`);
  console.error(`\n✗ check-order-form 실패 — ${errs.length}건`);
  process.exit(1);
}
console.log(`check-order-form OK — 박막 주문서 ${LOCALES.length}개(h1·안내 표 이름·값 3줄·data-product ${ORDER_FORM_SKU}) · 합쳐진 주소 ${OLD.length}개 페이지·사이트맵 없음 · 301 ${OLD.length * 2}줄 × 2파일 · HTML ${htmlCount}개 옛 주소 0건 · 들어오는 길(홈·문의·카드 ${MERGED_PRODUCT_PAGES.length}개·/request) 일치`);
