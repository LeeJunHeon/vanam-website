// 고객 화면용 예상 견적 판정 — 순수 모듈 (/api/quote-estimate · 접수 시 자동 견적이 쓴다).
//
// 고객에게는 세 가지 중 하나만 보여준다:
//   estimate — 자동 계산이 전부 되는 경우의 합계(부가세 포함) + USD 환산 + 유효기간
//   manual   — 하나라도 자동 계산이 안 되는 항목이 섞이면 금액 없이 "담당자 확인" 항목 목록
//   invalid  — 고객 입력 문제(샘플 수·두께 등) 목록
// customer 객체에는 단가·공급가액·세액·원가·장비/레시피/기판 ID 를 절대 넣지 않는다.
// 내부 확인용 값은 debug 로만 돌려준다 — API 응답에는 싣지 않는다(접수 시 자동 견적이 저장에만 쓴다).
//
// 담당자 확인 사유는 구조화 항목({code, …})으로 모으고, 문구는 manualLabel(고객)·manualLabelAdmin(담당자)이 만든다.
// 고객 문구에는 사유(reason·status·engineStatus)를 절대 넣지 않는다.
//
// ⚠️ 규칙은 DB 값으로 런타임에 판단한다. 실제 장비·레시피·기판 ID·단가를 코드에 적지 않는다.
// ⚠️ 엔진(computeQuote)과 USD 표기(formatUsd)는 인자로 받는다 — node 테스트가 빌드 없이 쓰기 위해.
import { mapFormToQuote, conv, parseThickness, REASON, QuoteMapError } from './quote-map.js';
import { SUBSTRATE_GRADES, GRADED_SUBSTRATES, TOTAL_RUNS_MAX, displayName } from './quote-fields.js';
import { materialLabel } from './material-value.js';

/** 입력 오류 목록은 앞에서 이만큼만 돌려준다(단계가 아주 많은 요청에서 응답이 커지지 않게). */
export const MAX_FORM_ERRORS = 30;

/** 이 수량 이상이면 담당자 확인 — 1회 투입 장수 표가 오면 planRuns 만 바꾸면 된다. */
export const SAMPLE_MANUAL_MIN = 10;
/**
 * 자동 계산 범위(10-01 출시 전 점검). 이보다 큰 두께·시간은 오타·장난 입력일 가능성이 커서
 * 금액을 내지 않고 담당자 확인으로 돌린다(그 단계만 '담당자 확인' 항목이 되고, 고객에게 금액은 보이지 않는다).
 */
export const AUTO_MAX_NM = 10000;   // 10 µm
export const AUTO_MAX_MIN = 1440;   // 24시간
// ↑ 세 값은 기본값이다. 운영 값은 관리자 '운영 설정'(src/lib/site-settings.js)에서 바꾸고,
//   호출부가 estimateForCustomer 의 limits 로 넘긴다(넘기지 않으면 이 기본값).

/** 두께(nm) 단위 공정 · 시간(min) 단위 공정 — src/lib/processes.ts 의 단위와 같다 */
const NM_PROCESSES = ['Sputter', 'ALD', 'Evaporator'];
const MIN_PROCESSES = ['PlasmaCleaning (In-situ)', 'PlasmaTreatment (Ex-situ)', 'Annealing'];

/** 기판 등급을 고르는 종류(폼 value) — 단일 출처는 quote-fields.js (이름 호환용 재수출) */
export const GRADED_TYPES = GRADED_SUBSTRATES;
export const GRADES = SUBSTRATE_GRADES;
/** 폼 크기 value → 인치 */
const SIZE_INCH = { '4inch': 4, '6inch': 6, '2inch_or_piece': 2 };

const TEXT = {
  ko: {
    samples: '샘플 수량을 1 이상의 정수로 입력해 주세요.',
    noSteps: '공정을 1개 이상 추가해 주세요.',
    process: (n) => `${n}단계 공정을 선택해 주세요.`,
    material: (n) => `${n}단계 물질을 선택해 주세요.`,
    thickness: (n) => `${n}단계 두께를 숫자로 입력해 주세요.`,
    minutes: (n) => `${n}단계 시간을 숫자로 입력해 주세요.`,
    grade: '기판 등급(Test / Prime)을 선택해 주세요.',
    runs: '총 진행 횟수를 1 이상의 숫자로 입력해 주세요.',
    step: (n, p, m) => `${n}단계 ${p}${m ? ` ${m}` : ''}`,
    measure: (m) => `분석: ${m}`,
    substrate: (t, s, g) => `기판: ${[t, s, g].filter(Boolean).join(' ')}`,
    sizeOther: '기타 크기',
    typeOther: '기타 종류',
    size2: '2 inch 이하·조각',
    manySamples: (n) => `샘플 수량 ${n}개 이상`,
    manyRuns: (n) => `총 진행 횟수 ${n}회`,
    size: '공정 단계가 많아 담당자가 직접 계산합니다',
    pricing: '가격 자료 확인',
    inputStep: (n) => `${n}단계 입력 확인`,
    inputSamples: '샘플 수량 확인',
    inputGrade: '기판 등급 확인',
    input: '입력 확인',
  },
  en: {
    samples: 'Enter the number of samples as a whole number of 1 or more.',
    noSteps: 'Add at least one process step.',
    process: (n) => `Select the process for step ${n}.`,
    material: (n) => `Select the material for step ${n}.`,
    thickness: (n) => `Enter the thickness for step ${n} as a number.`,
    minutes: (n) => `Enter the time for step ${n} as a number.`,
    grade: 'Select the substrate grade (Test / Prime).',
    runs: 'Enter the total number of runs (1 or more).',
    step: (n, p, m) => `Step ${n} ${p}${m ? ` ${m}` : ''}`,
    measure: (m) => `Analysis: ${m}`,
    substrate: (t, s, g) => `Substrate: ${[t, s, g].filter(Boolean).join(' ')}`,
    sizeOther: 'other size',
    typeOther: 'other type',
    size2: '≤2 inch / piece',
    manySamples: (n) => `${n} or more samples`,
    manyRuns: (n) => `${n} total runs`,
    size: 'Many process steps — our team will calculate this quote',
    pricing: 'Pricing data review',
    inputStep: (n) => `Check the input for step ${n}`,
    inputSamples: 'Check the number of samples',
    inputGrade: 'Check the substrate grade',
    input: 'Check your input',
  },
};

/** Al2O3 → Al₂O₃, N2 → N₂ (고객 문구 표기용) */
const SUBS = ['₀', '₁', '₂', '₃', '₄', '₅', '₆', '₇', '₈', '₉'];
export const prettyFormula = (s) => String(s ?? '').replace(/(?<=[A-Za-z)])(\d+)/g, (d) => [...d].map((c) => SUBS[+c]).join(''));

const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
const isActive = (v) => v === true || v === 1 || v === '1';

/**
 * 샘플 수량 판정(12-09 — 폼이 글자 입력으로 바뀌었다).
 *   'empty' — 비었다 → 입력 오류(지금처럼)
 *   'count' — 1 이상의 정수로 읽힌다('5' · 5) → 지금과 같은 계산
 *   'bad'   — 0·음수 정수 → 입력 오류(지금처럼)
 *   'text'  — 값은 있는데 정수가 아니다('1X1cm 2개, 4인치 1장' · '2.5') → 담당자 확인(금액 계산·저장 안 함)
 * @param {unknown} v @returns {'empty'|'count'|'bad'|'text'}
 */
export function sampleKind(v) {
  const n = conv(v);
  if (n === null) return 'empty';
  if (isInt(n)) return n >= 1 ? 'count' : 'bad';
  return 'text';
}

/**
 * 총 진행 횟수(12-09). 키가 없거나 null 이면 1(옛 접수 건·옛 화면 — 영향 없음).
 * 1~999 정수가 아니면 null(입력 오류). 폼은 숫자 칸이라 글자('3')로도 온다.
 * @param {unknown} v @returns {number|null}
 */
export function totalRunsValue(v) {
  if (v === undefined || v === null) return 1;
  const n = conv(v);
  return isInt(n) && n >= 1 && n <= TOTAL_RUNS_MAX ? n : null;
}

/**
 * 회수 계획 — 지금은 1회 투입 장수 표가 없어서 샘플 수량만 본다.
 * manualMin(기본 SAMPLE_MANUAL_MIN) 미만이면 1회, 이상이면 담당자 확인. 표가 오면 이 함수만 바꾼다.
 * @param {number} sampleCount @param {number} [manualMin] 운영 설정 '담당자 확인 샘플 수량'
 * @returns {{runs: number, manual: boolean}}
 */
export function planRuns(sampleCount, manualMin = SAMPLE_MANUAL_MIN) {
  return { runs: 1, manual: sampleCount >= manualMin };
}

/** 운영 설정 한도 → 실제로 쓸 값(빠졌거나 이상하면 기본값) */
function limitsOf(l) {
  const ok = (v, d) => (Number.isInteger(v) && v >= 1 ? v : d);
  return { sampleManualMin: ok(l?.sampleManualMin, SAMPLE_MANUAL_MIN), maxNm: ok(l?.maxNm, AUTO_MAX_NM), maxMin: ok(l?.maxMin, AUTO_MAX_MIN) };
}

/**
 * 구매 요청 기판 매칭.
 * @param {{catalog_id: string, item_name: string, size_inch: unknown, oxide_nm: unknown, cost_per_unit: unknown, active: unknown}[]} rows
 * @param {{type: string, size: string, grade?: string}} sel 폼 value 그대로
 * @returns {{status: 'ok'|'none'|'ambiguous', row?: any, matched: string[]}}
 */
export function matchSubstrate(rows, sel) {
  const inch = SIZE_INCH[String(sel?.size ?? '')];
  const type = String(sel?.type ?? '');
  const grade = String(sel?.grade ?? '');
  const has = (name, word) => new RegExp(word, 'i').test(String(name ?? ''));
  const oxide = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
  const typeOk = {
    Silicon: (r) => has(r.item_name, 'boron') && oxide(r.oxide_nm) === null,
    'Silicon oxide': (r) => has(r.item_name, 'boron') && oxide(r.oxide_nm) > 0,
    Sapphire: (r) => has(r.item_name, 'sapphire'),
  }[type];
  if (!inch || !typeOk) return { status: 'none', matched: [] };
  const gradeWord = { Test: 'test', Prime: 'prime' }[grade];
  const list = (Array.isArray(rows) ? rows : [])
    .filter((r) => isActive(r.active) && Number(r.size_inch) === inch && typeOk(r))
    .filter((r) => !GRADED_TYPES.includes(type) || (gradeWord && has(r.item_name, gradeWord)))
    .sort((a, b) => String(a.catalog_id).localeCompare(String(b.catalog_id)));
  const matched = list.map((r) => String(r.catalog_id));
  if (list.length === 0) return { status: 'none', matched };
  const costs = new Set(list.map((r) => String(r.cost_per_unit)));
  if (costs.size > 1) return { status: 'ambiguous', matched };
  return { status: 'ok', row: list[0], matched };
}

/** YYYY-MM-DD + n일 */
export function addDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * 고객 입력 검증. 문제가 있으면 계산하지 않는다.
 * @returns {{step?: number, field: string, message: string}[]}
 */
export function validateForm(form, T) {
  const errs = [];
  const steps = Array.isArray(form?.steps) ? form.steps : [];
  // 글자 샘플 수량('1X1cm 2개')은 오류가 아니다 — estimateForCustomer 가 담당자 확인으로 돌린다
  const sk = sampleKind(form?.sampleCount);
  if (sk === 'empty' || sk === 'bad') errs.push({ field: 'sampleCount', message: T.samples });
  if (totalRunsValue(form?.totalRuns) === null) errs.push({ field: 'totalRuns', message: T.runs });
  if (steps.length === 0) errs.push({ field: 'process', message: T.noSteps });
  steps.forEach((s, i) => {
    const no = i + 1;
    const p = String(s?.process ?? '');
    if (!p) return errs.push({ step: no, field: 'process', message: T.process(no) });
    if (!String(s?.material ?? '').trim()) return errs.push({ step: no, field: 'material', message: T.material(no) });
    if (NM_PROCESSES.includes(p)) {
      const t = parseThickness(s?.value);
      if (!(typeof t === 'number' && t > 0)) errs.push({ step: no, field: 'value', message: T.thickness(no) });
    } else if (MIN_PROCESSES.includes(p)) {
      const m = conv(s?.value);
      if (!(typeof m === 'number' && m >= 0)) errs.push({ step: no, field: 'value', message: T.minutes(no) });
    }
  });
  if (form?.delivery === 'purchase' && GRADED_TYPES.includes(String(form?.substrateType ?? ''))
    && !GRADES.includes(String(form?.substrateGrade ?? ''))) {
    errs.push({ field: 'substrateGrade', message: T.grade });
  }
  return errs.slice(0, MAX_FORM_ERRORS);
}

// ── 담당자 확인 사유 → 문구 ────────────────────────────────────────────
/**
 * @typedef {{code:'samples', min?: number}
 *   | {code:'substrate', type:string, size:string, grade:string, status:'none'|'ambiguous'}
 *   | {code:'step', step:number, process:string, material:string, reason:string}
 *   | {code:'measure', name:string, other?: true}
 *   | {code:'runs', count:number}
 *   | {code:'pricing', engineStatus:string}
 *   | {code:'size', what:'items'|'layers', count:number, max:number}
 *   | {code:'input', step?:number, field:string}} ManualEntry
 */

/** 기판 항목 → '종류 크기 등급' 조각 (고객·담당자 공용) */
function substrateParts(e, T) {
  const type = String(e.type ?? '');
  const size = String(e.size ?? '');
  return [
    type === '__other__' || !type ? T.typeOther : type,
    size === '__other__' || !size ? T.sizeOther : size === '2inch_or_piece' ? T.size2 : size.replace('inch', ' inch'),
    GRADED_TYPES.includes(type) ? String(e.grade ?? '') : '',
  ];
}

/**
 * 고객 문구. 사유(reason·status·engineStatus)는 넣지 않는다.
 * @param {ManualEntry} e @param {string} locale 'ko'|'en'
 */
export function manualLabel(e, locale) {
  const T = TEXT[locale === 'en' ? 'en' : 'ko'];
  switch (e?.code) {
    // min = 판정 때의 운영 설정 값(10-12 전 저장 건에는 없다 → 그때 기본값)
    case 'samples': return T.manySamples(Number.isInteger(e.min) ? e.min : SAMPLE_MANUAL_MIN);
    case 'substrate': return T.substrate(...substrateParts(e, T));
    // 공정·분석 이름은 표시용 띄어쓰기(SheetResistance → Sheet Resistance) — 폼·요청서와 같은 함수
    case 'step': return T.step(e.step, displayName(e.process), prettyFormula(materialLabel(e.material)));
    // other = 분석 '기타 (직접 입력)' — 고객이 쓴 글자 그대로(표시용 띄어쓰기를 넣지 않는다)
    case 'measure': return T.measure(e.other ? String(e.name ?? '') : displayName(e.name));
    case 'runs': return T.manyRuns(e.count);
    case 'pricing': return T.pricing;
    case 'size': return T.size;
    case 'input':
      if (e.step) return T.inputStep(e.step);
      if (e.field === 'sampleCount') return T.inputSamples;
      if (e.field === 'substrateGrade') return T.inputGrade;
      return T.input;
    default: return T.input;
  }
}

const INPUT_FIELD_KO = { value: '두께·시간', material: '물질', process: '공정' };

/**
 * 담당자 문구(한글, 사유 포함) — 구글챗 알림·관리자 화면용.
 * @param {ManualEntry} e
 */
export function manualLabelAdmin(e) {
  const T = TEXT.ko;
  switch (e?.code) {
    case 'samples': return T.manySamples(Number.isInteger(e.min) ? e.min : SAMPLE_MANUAL_MIN);
    case 'substrate':
      return `${T.substrate(...substrateParts(e, T))} — ${e.status === 'ambiguous' ? '같은 사양 원가가 다름' : '목록에 없음'}`;
    case 'step': return `${T.step(e.step, displayName(e.process), prettyFormula(materialLabel(e.material)))} — ${REASON[e.reason] ?? e.reason}`;
    case 'measure': return `${T.measure(e.other ? String(e.name ?? '') : displayName(e.name))} — ${e.other ? '기타(직접 입력)' : '가격 자료 없음'}`;
    case 'runs': return `${T.manyRuns(e.count)} — 시퀀스 반복 진행`;
    case 'pricing': return `${T.pricing} — 엔진 상태: ${e.engineStatus}`;
    case 'size':
      return `자동 계산 한도 초과 — ${e.what === 'layers' ? '층' : '품목'} ${e.count}개(최대 ${e.max}) · 편집기에서 품목을 묶어 입력`;
    case 'input':
      if (e.step) return `${T.inputStep(e.step)}(${INPUT_FIELD_KO[e.field] ?? '입력'})`;
      if (e.field === 'sampleCount') return T.inputSamples;
      if (e.field === 'substrateGrade') return T.inputGrade;
      return T.input;
    default: return T.input;
  }
}

/**
 * 고객 응답 + 내부 확인용 debug.
 * @param {object} args
 * @param {any} args.form 폼 입력 (steps·measurements·sampleCount·delivery·substrateType·substrateSize·substrateGrade·locale)
 * @param {{policy: any[], recipes: any[], equipment: any[], substrates: any[]}} args.priceDb
 * @param {(db: any, q: any) => any} args.computeQuote
 * @param {(krw: number, rate: number) => string} args.formatUsd
 * @param {number} args.usdRate
 * @param {string} args.today 한국 날짜 YYYY-MM-DD
 * @param {{sampleManualMin?: number, maxNm?: number, maxMin?: number}} [args.limits] 운영 설정 한도(site-settings.js quoteLimitsOf) — 없으면 기본값
 */
export function estimateForCustomer({ form, priceDb, computeQuote, formatUsd, usdRate, today, limits }) {
  const L = limitsOf(limits);
  const locale = form?.locale === 'en' ? 'en' : 'ko';
  const T = TEXT[locale];

  const errors = validateForm(form, T);
  if (errors.length) return { customer: { kind: 'invalid', errors }, debug: { flags: { stage: 'validate' }, errors } };

  /** @type {ManualEntry[]} */
  const manual = [];
  const seen = new Set();
  const addManual = (entry) => {
    const key = JSON.stringify(entry);
    if (!seen.has(key)) { seen.add(key); manual.push(entry); }
  };
  // 금액을 계산·저장하지 않고 담당자 확인으로 넘기는 사유가 있는가(범위 초과 단계와 같은 원칙)
  let noAuto = false;

  // 샘플 수량 — 정수면 지금과 같고, 글자('1X1cm 2개, 4인치 1장')면 담당자 확인('샘플 수량 확인')
  const sampleIsText = sampleKind(form.sampleCount) === 'text';
  const sampleCount = sampleIsText ? null : /** @type {number} */ (conv(form.sampleCount));
  if (sampleIsText) { addManual({ code: 'input', field: 'sampleCount' }); noAuto = true; }

  // 회수 — 글자 샘플 수량이면 회수 판정을 하지 않는다(이미 담당자 확인)
  const runsPlan = sampleCount === null ? { runs: 1, manual: false } : planRuns(sampleCount, L.sampleManualMin);
  if (runsPlan.manual) addManual({ code: 'samples', min: L.sampleManualMin });

  // 총 진행 횟수(12-09) — 2 이상이면 담당자 확인. 1이거나 키가 없으면(옛 건) 영향 없다.
  const totalRuns = /** @type {number} */ (totalRunsValue(form.totalRuns));
  if (totalRuns >= 2) { addManual({ code: 'runs', count: totalRuns }); noAuto = true; }

  // 자동 계산 범위를 넘는 두께·시간 → 그 단계는 담당자 확인(엔진도 돌리지 않는다 — 터무니없는 금액을 저장하지 않게)
  let overLimit = false;
  (Array.isArray(form.steps) ? form.steps : []).forEach((s, i) => {
    const p = String(s?.process ?? '');
    const nm = NM_PROCESSES.includes(p);
    const v = nm ? parseThickness(s?.value) : MIN_PROCESSES.includes(p) ? conv(s?.value) : null;
    if (typeof v === 'number' && v > (nm ? L.maxNm : L.maxMin)) {
      addManual({ code: 'step', step: i + 1, process: p, material: String(s?.material ?? ''), reason: 'overLimit' });
      overLimit = true;
    }
  });

  // 기판 (구매 요청일 때만)
  let substrate = { status: 'notPurchase', matched: [] };
  let substrateId = null;
  if (form.delivery === 'purchase') {
    substrate = matchSubstrate(priceDb.substrates, { type: form.substrateType, size: form.substrateSize, grade: form.substrateGrade });
    if (substrate.status === 'ok') substrateId = String(substrate.row.catalog_id);
    else {
      addManual({
        code: 'substrate',
        type: String(form.substrateType ?? ''),
        size: String(form.substrateSize ?? ''),
        grade: String(form.substrateGrade ?? ''),
        status: /** @type {'none'|'ambiguous'} */ (substrate.status),
      });
    }
  }

  // 품목 15개·층 100개(엑셀 V3 한도)를 넘으면 자동 계산하지 않고 담당자 확인으로 돌린다. 다른 변환 오류는 그대로 던진다.
  let mapped = null;
  try {
    // 글자 샘플 수량은 장수로 넘기지 않는다(기판 투입 장수 자리에 글자가 들어가지 않게 — 어차피 계산하지 않는다)
    mapped = mapFormToQuote(sampleIsText ? { ...form, sampleCount: null } : form, priceDb.recipes, { margin: '기본', runs: runsPlan.runs, substrateId });
  } catch (e) {
    if (!(e instanceof QuoteMapError) || (e.code !== 'too_many_items' && e.code !== 'too_many_layers')) throw e;
    addManual({ code: 'size', what: e.code === 'too_many_layers' ? 'layers' : 'items', count: Number(e.detail?.count), max: Number(e.detail?.max) });
  }

  // 산정 제외 단계 → 구조화 항목
  for (const e of mapped?.extras ?? []) {
    if (e.kind === 'measurement') addManual({ code: 'measure', name: e.process });
    else addManual({ code: 'step', step: e.step, process: e.process, material: e.material, reason: e.kind });
  }
  // 분석 '기타 (직접 입력)' — 분석 항목 하나로 보고 기존 분석과 같은 담당자 확인
  const measureOther = String(form.measureOther ?? '').trim();
  if (measureOther) addManual({ code: 'measure', name: measureOther, other: true });

  const result = mapped?.items.length && !overLimit && !noAuto ? computeQuote(priceDb, { items: mapped.items, layers: mapped.layers }) : null;
  // 입력은 검증했으니 남은 엔진 오류는 가격 자료 쪽이다
  if (result && result.status !== '정상') addManual({ code: 'pricing', engineStatus: String(result.status) });

  const policyDays = Number((priceDb.policy ?? []).find((p) => p.key === 'quote_valid_days')?.value);
  const validDays = Number.isFinite(policyDays) && policyDays > 0 ? policyDays : null;

  /** @type {any} */
  let customer;
  // 같은 단계가 사유 둘(예: 가격 자료 없음 + 범위 초과)로 들어와도 고객 문구는 한 번만(사유는 고객에게 보이지 않는다)
  if (manual.length || !result) customer = { kind: 'manual', manual: [...new Set(manual.map((e) => manualLabel(e, locale)))] };
  else {
    const total = /** @type {number} */ (result.total);
    customer = {
      kind: 'estimate',
      totalKrw: total,
      totalKrwText: `₩${total.toLocaleString('ko-KR')}`,
      totalUsdText: formatUsd(total, usdRate),
      usdRate,
      validDays,
      validUntil: validDays ? addDays(today, validDays) : null,
    };
  }

  const debug = {
    plan: mapped?.plan ?? null,
    input: mapped ? { items: mapped.items, layers: mapped.layers } : null,
    result,
    extras: mapped?.extras ?? [],
    manual,
    flags: {
      samples: { count: sampleCount, text: sampleIsText, runs: runsPlan.runs, manualAtOrAbove: L.sampleManualMin, manual: runsPlan.manual },
      totalRuns,
      substrate: { ...substrate, row: undefined, chosen: substrateId },
    },
  };
  return { customer, debug };
}

/** 고객 응답에 절대 들어가면 안 되는 키 — 테스트·점검 스크립트가 쓴다 */
export const FORBIDDEN_CUSTOMER_KEYS = ['unitPrice', 'supply', 'vat', 'cost', 'breakdown', 'recipeId', 'recipe_id',
  'equipmentId', 'equipment_id', 'substrateId', 'catalog_id', 'items', 'layers', 'markup', 'plan', 'result'];
