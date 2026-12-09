// 소재 라이브러리의 화학식(formula) → 견적 폼의 소재 value 문자열.
//
// 왜 한 곳에 두는가: 같은 문자열을 세 곳이 만든다 —
//   ① 견적 폼 소재 옵션 파생            (src/lib/processes.ts)
//   ② "이 물질로 견적 문의" CTA 의 ?material=  (MaterialsLibrary.astro / MaterialDetail.astro)
//   ③ 그 링크를 받아 폼을 채우는 프리필   (QuoteForm.astro 클라이언트 스크립트)
// 세 곳이 각자 만들면 한 글자만 어긋나도 프리필이 "조용히 무시"로 끝난다(원인 추적 불가).
// → 문자열을 만드는 함수는 이 파일의 materialValue 하나뿐이다.
//
// ⚠️ .ts 가 아니라 .js 인 이유: Astro(.astro/.ts)와 node 검증 스크립트
//    (scripts/check-material-values.mjs)가 빌드 없이 같은 파일을 그대로 import 해야 한다.
//    타입은 JSDoc 으로 붙인다(tsconfig 의 allowJs 로 타입 검사 대상에 들어온다).

/** 유니코드 아래첨자 → ASCII. Al₂O₃ → Al2O3, SiNₓ → SiNx */
const SUBSCRIPTS = /** @type {Record<string, string>} */ ({
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4',
  '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9', 'ₓ': 'x',
});

/**
 * 정규화 예외표 — [현재 라이브러리 표기를 정규화한 문자열 → 실제로 써야 할 value].
 *
 * 등재 기준은 하나뿐이다: **정규화만 하면 이미 쓰이고 있는 기존 value 와 달라지는 것**.
 * 기존 value 는 견적 요청 payload·D1 저장·구글챗 알림·조회 화면에 그대로 남아 있으므로
 * 바꾸면 과거 데이터와 어긋난다.
 *   - InGaZnO: 화면 표기는 InGaZnO, 폼의 기존 value 는 IGZO
 * 누락은 scripts/check-material-values.mjs 가 기존 value 전수 대조로 잡는다.
 */
export const VALUE_EXCEPTIONS = /** @type {Record<string, string>} */ ({
  InGaZnO: 'IGZO',
  // 상(相)이 다른 텅스텐 — 화면 표기는 α-W·β-W 지만 견적 폼에서는 기존 value 'W' 하나로 받는다.
  'α-W': 'W',
  'β-W': 'W',
});

/**
 * 여러 라이브러리 표기가 하나의 견적 value 로 묶이는 경우 — [value → 묶이는 라이브러리 표기들].
 * 같은 방식(system) 안에서 value 가 겹치는 것은 원래 오류(검사 ③)지만, 여기에 명시한 묶음만 허용한다.
 * 폼 선택지는 value 하나(예: 'W')만 나오고, 라이브러리 CTA 는 모두 ?material=<value> 로 프리필한다.
 * 검사 스크립트가 "등록된 표기가 라이브러리에 실재 · value 로 정확히 정규화 · 등록 밖의 중복 없음" 을 확인한다.
 */
export const MERGED_FORMS = /** @type {Record<string, string[]>} */ ({
  W: ['α-W', 'β-W'],
});

/**
 * 옛 링크 별칭 — [옛 정규화 문자열 → 현재 value].
 * 라이브러리에서 표기가 바뀌어 더 이상 나오지 않는 옛 정규화 문자열 → 현재 value.
 * 이미 나간 ?material= 링크 호환용(예: SiNₓ→SiN 표기 변경 전 링크의 ?material=SiNx).
 * VALUE_EXCEPTIONS 와 달리 현재 라이브러리 소재와 겹치면 안 된다(검사 스크립트가 확인).
 */
export const LEGACY_ALIASES = /** @type {Record<string, string>} */ ({
  SiNx: 'SiN',
});

/**
 * 화학식을 견적 폼 value 로 바꾼다. 이미 ASCII 인 값(주소창에서 돌아온 ?material=)을
 * 다시 넣어도 같은 결과가 나온다(멱등).
 * @param {string} formula 예: 'Al₂O₃' | 'Al2O3' | 'SiNₓ'
 * @returns {string} 예: 'Al2O3' | 'Al2O3' | 'SiN'
 */
export function materialValue(formula) {
  const ascii = String(formula ?? '').replace(/[₀-₉ₓ]/g, (c) => SUBSCRIPTS[c] ?? c);
  return VALUE_EXCEPTIONS[ascii] ?? LEGACY_ALIASES[ascii] ?? ascii;
}

/**
 * 표시 이름 — [견적 폼 value → 화면에 보이는 글자].
 * value 는 기존 데이터(견적 payload·D1·가격 DB) 호환을 위해 고정하고, 사람이 보는 글자만 바꾼다.
 */
export const DISPLAY_LABELS = /** @type {Record<string, string>} */ ({
  IGZO: 'InGaZnO',
});

/**
 * 견적 폼 value → 화면 표기. 표시부에서만 쓴다(저장·비교·가격 매칭은 value 그대로).
 * @param {string} value 예: 'IGZO'
 * @returns {string} 예: 'InGaZnO'
 */
export function materialLabel(value) {
  const v = String(value ?? '');
  return Object.prototype.hasOwnProperty.call(DISPLAY_LABELS, v) ? DISPLAY_LABELS[v] : v;
}

/**
 * 쉼표로 이어 저장된 value 목록("IGZO, ITO") → 각각 표시 이름으로. 표시부 전용.
 * @param {unknown} list
 * @returns {string}
 */
export function materialLabels(list) {
  return String(list ?? '').split(/(\s*,\s*)/).map((t, i) => (i % 2 ? t : materialLabel(t))).join('');
}

/**
 * 가격 DB 레시피 물질명 → 표시용. 괄호 앞 기본 이름이 표시 이름이 있는 value 와 일치할 때만
 * 그 부분을 label 로 바꾸고(괄호 등 나머지 보존), 아니면 name 을 그대로(바이트 동일) 돌려준다.
 * 표시부 전용 — 레시피 매칭·저장은 DB 의 물질명 그대로.
 * @param {unknown} name 예: 'IGZO' | 'IGZO (RF)' | 'AlN(Fake)'
 * @returns {string}
 */
export function recipeMaterialLabel(name) {
  const s = String(name ?? '');
  const open = s.indexOf('(');
  const head = open < 0 ? s : s.slice(0, open);
  const tail = open < 0 ? '' : s.slice(open);
  const base = head.trim();
  if (!base) return s;
  const value = materialValue(base);
  if (!Object.prototype.hasOwnProperty.call(DISPLAY_LABELS, value)) return s;
  const lead = head.slice(0, head.indexOf(base));
  const trail = head.slice(lead.length + base.length);
  return lead + DISPLAY_LABELS[value] + trail + tail;
}

/**
 * 그룹 안 정렬 키 — MaterialsLibrary.astro 의 칩 정렬과 같은 규칙(소문자 알파벳순).
 * @param {string} value
 */
export function materialSortKey(value) {
  return materialValue(value).toLowerCase();
}

// ── 라이브러리 system ↔ 견적 폼 공정 ─────────────────────────────
// 라이브러리의 system 은 sputter(= "PVD — Sputter & Evaporator")·ald 두 가지뿐이다.
// 폼은 Sputter 와 Evaporator 를 따로 받으므로, 라이브러리에선 sputter 로 분류돼 있어도
// 실제로는 Evaporator 로만 증착하는 물질을 아래 EVAPORATOR_ONLY 에 적는다.
//   → processes.ts: Sputter 선택지에서 빠지고 Evaporator 선택지에 들어간다.
//   → QuoteForm 프리필: CTA 의 ?system=sputter&material=Ag 를 Evaporator + Ag 로 채운다.
// 쓰는 곳이 서버(processes.ts)·클라이언트(QuoteForm 프리필)·node 게이트 셋이라 여기(.js) 둔다.

/** 라이브러리 system → 견적 폼 공정 이름 (기본 대응) */
export const SYSTEM_TO_PROCESS = /** @type {Record<string, string>} */ ({ sputter: 'Sputter', ald: 'ALD' });

/** 라이브러리에선 sputter(PVD)지만 폼에서는 Evaporator 로만 받는 물질 (폼 value) */
export const EVAPORATOR_ONLY = /** @type {readonly string[]} */ (Object.freeze(['Ag', 'Te']));

/**
 * CTA 의 ?system= · ?material= → 견적 폼 공정 이름. 대응이 없으면 ''.
 * @param {string} system 'sputter' | 'ald' (대소문자·공백 무시)
 * @param {string} material 폼 value 또는 라이브러리 화학식
 * @returns {string}
 */
export function formProcessFor(system, material) {
  const sys = String(system ?? '').trim().toLowerCase();
  // hasOwnProperty.call — ?system=__proto__ 같은 값이 프로토타입을 집어 오지 않게(Object.hasOwn 은 구형 사파리에 없다)
  const base = Object.prototype.hasOwnProperty.call(SYSTEM_TO_PROCESS, sys) ? SYSTEM_TO_PROCESS[sys] : '';
  if (base === 'Sputter' && EVAPORATOR_ONLY.includes(materialValue(material))) return 'Evaporator';
  return base;
}

/**
 * 견적 폼 선택지에서 빼는 value — 소재 라이브러리(상세 페이지·메타 설명)에는 그대로 두고, 견적 폼 물질 드롭다운에만 없다.
 *   OMO(산화물-금속-산화물 다층막): 한 물질이 아니라 여러 층의 조합이라, 공정 시퀀스에서 층마다 물질을 골라 적는다
 *   (12-09 개선안 — 'OMO' 하나를 고르면 어떤 층을 몇 nm 로 쌓을지가 빠진 채 접수됐다).
 * 쓰는 곳: processes.ts 파생(fromLibrary)이 건너뛴다 · quoteParams 가 프리필 파라미터를 붙이지 않는다.
 * 과거 접수 건에 저장된 'OMO' 는 조회·요청서가 저장값 그대로 보여 준다(여기는 새 선택지에만 영향).
 * scripts/check-material-values.mjs 가 "라이브러리에 실재 · 파생 옵션에 없음 · CTA 에 프리필 없음"을 확인한다.
 */
export const QUOTE_FORM_EXCLUDED = /** @type {readonly string[]} */ (Object.freeze(['OMO']));

/**
 * 견적 폼으로 보내는 CTA 링크의 쿼리·해시.
 * 견적 폼 선택지에서 뺀 물질(QUOTE_FORM_EXCLUDED)은 ?material=&system= 없이 '#quote' 만 —
 * 드롭다운에 없는 값을 넘기면 프리필이 조용히 실패하는 링크가 되기 때문이다.
 * @param {string} system 'sputter' | 'ald'
 * @param {string} formula 라이브러리 표기 화학식
 */
export function quoteParams(system, formula) {
  if (QUOTE_FORM_EXCLUDED.includes(materialValue(formula))) return '#quote';
  return `?material=${encodeURIComponent(materialValue(formula))}&system=${encodeURIComponent(system)}#quote`;
}

// ── 소재 분류 ↔ 제품 페이지 ↔ 폼 필터 ────────────────────────────
// 두 표가 서로 맞물려야 CTA 가 살아 있다:
//   CATEGORY_TO_PRODUCT 가 소재를 어떤 제품 페이지로 보내고,
//   그 페이지의 PRODUCT_MAT_FILTER 가 그 분류를 통과시켜야 소재가 드롭다운에 남는다.
// 어긋나면 링크는 열리는데 프리필만 조용히 실패한다(0907b 의 Si 가 정확히 그랬다).
// → 두 표를 한 파일에 두고, scripts/check-material-values.mjs 가 정합을 강제한다.

/**
 * 소재 분류 → 견적 폼이 있는 제품 페이지 ID.
 * 여기 없는 분류는 /contact 로 폴백한다(새 분류가 생겼는데 갈 제품이 없을 때의 안전망).
 * Semiconductor(Si)는 전용 제품이 없어 금속 페이지에서 함께 받는다.
 */
export const CATEGORY_TO_PRODUCT = /** @type {Record<string, string>} */ ({
  Oxide: 'oxides',
  Nitride: 'nitrides',
  Metal: 'metals',
  Semiconductor: 'metals',
  Multilayer: 'multilayers',
});

/**
 * 제품 ID(products/*.json 파일명) → 그 페이지의 물질 드롭다운에 보일 분류.
 * 목록에 없는 제품(wafers 등)은 전체 노출(null).
 * 'gas' 는 플라즈마·열처리 공정용이라 증착 제품 페이지에는 항상 함께 둔다.
 */
export const PRODUCT_MAT_FILTER = /** @type {Record<string, string[] | null>} */ ({
  oxides: ['Oxide', 'gas'],
  nitrides: ['Nitride', 'gas'],
  // Semiconductor(Si)는 금속 페이지에서 받는다 — CATEGORY_TO_PRODUCT 와 짝이다.
  metals: ['Metal', 'Semiconductor', 'gas'],
  multilayers: null, // 다층은 전체 물질 조합
});
