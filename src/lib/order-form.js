// 박막 주문서 — 단일 출처 (2026-12-10, 홈페이지 개선안 3번)
//
// 예전에는 제품 분류 4곳(/product/oxides|nitrides|metals|multilayers/)이 저마다 견적 폼을 갖고,
// 소재 분류 → 제품 페이지 → 물질 필터 두 표(CATEGORY_TO_PRODUCT · PRODUCT_MAT_FILTER)가 맞물려야 CTA 가 살았다.
// 이제 코팅 서비스의 견적 폼은 "박막 주문서" 한 페이지(/product/thin-film/)뿐이다.
// "어디로 보내는가(주소) · 접수 기록에 무엇으로 남는가(product_sku · 상품 이름)"를 이 파일 한 곳에 둔다 —
// 화면(Astro)·서버(메일·조회)·node 게이트(scripts/check-order-form.mjs 등)가 모두 이 값을 import 한다.
// ⚠️ .ts 가 아니라 .js 인 이유: node 검사 스크립트가 빌드 없이 그대로 import 해야 규칙이 한 곳에만 있다.

/** 접수 기록(inquiries.product_sku)에 남는 값 */
export const ORDER_FORM_SKU = 'thin-film';

/** 박막 주문서 경로 — 언어 접두사·끝 슬래시 없음. 링크는 localePath(locale, ORDER_FORM_PATH) 로 만든다(src/lib/site-path.js). */
export const ORDER_FORM_PATH = '/product/thin-film';

/** 접수 기록의 상품 이름(메일·조회·관리자 표시). 화면 제목 '박막 주문서'(site.json quote.form.orderFormTitle)와 다른 값이다. */
export const ORDER_FORM_NAME = Object.freeze({ ko: '박막 증착', en: 'Thin-film deposition' });

/** 박막 주문서로 합쳐져 상세 페이지가 없어진 제품 분류(옛 주소는 public/_redirects 에서 301). */
export const MERGED_PRODUCT_PAGES = Object.freeze(['oxides', 'nitrides', 'metals', 'multilayers']);

/** 코팅 서비스 제품(products 컬렉션 category 'coating')은 상세 페이지 없이 박막 주문서로 간다. */
export const usesOrderForm = (data) => data?.category === 'coating';

/** 박막 주문서 접수 건이면 그 언어의 상품 이름, 아니면 undefined(예전 id 는 카탈로그가 맡는다). */
export const orderFormName = (sku, locale) => (sku === ORDER_FORM_SKU ? ORDER_FORM_NAME[locale === 'ko' ? 'ko' : 'en'] : undefined);
