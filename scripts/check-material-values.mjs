// scripts/check-material-values.mjs — 견적 폼 소재 value 불변 게이트 (0907b, 재발 방지 가드레일)
//
// 왜 있는가: 견적 폼의 Sputter/ALD 소재 목록은 이제 손으로 적지 않고 소재 라이브러리
// (src/content/materials/*.json)의 formula 에서 파생한다(src/lib/processes.ts).
// 그런데 그 value 문자열은 이미 제출 payload·D1(inquiries)·구글챗 알림·조회 화면에
// 그대로 저장돼 있다. 파생 규칙이 한 글자라도 다르게 만들면
//   ① 과거 데이터와 새 데이터의 소재 표기가 갈리고
//   ② 라이브러리 CTA → 견적 폼 프리필이 "조용히 무시"로 끝난다(증상 없이 기능만 사라짐).
// 대표 사례: SiNₓ 는 정규화하면 "SiNx" 지만 기존 value 는 "SiN" 이다.
// → 파생 규칙(material-value.js)이 기존 value 를 전부 그대로 재현하는지 빌드 전에 못 박는다.
//
// 검사 4종:
//   ① BASELINE(개편 직전 하드코딩 목록)의 모든 value 가 파생 결과에 바이트 단위로 존재
//   ② 라이브러리 소재 중 옵션에 못 들어간 것 = 견적 폼 제외 목록(QUOTE_FORM_EXCLUDED)에 적힌 것뿐
//   ③ 파생 value 중복 없음 (같은 방식 안에서)
//   ④ VALUE_EXCEPTIONS 에 죽은 항목 없음 (정규화만으로 충분한데 예외로 적어둔 것)
//      + LEGACY_ALIASES(옛 링크 별칭): 현재 소재와 안 겹침 · 가리키는 value 가 옵션에 존재 · materialValue 가 그대로 반환
//   ⑤ CTA 프리필 정합: 견적 폼 제외가 아닌 모든 소재의 프리필(?material=&system=)이 그 공정(formProcessFor) 선택지에 있다
//      + 빌드 결과가 있으면 소재 페이지의 ?material= 링크가 전부 그 언어의 박막 주문서(src/lib/order-form.js) 주소로 시작한다
//      (12-10 전에는 소재 분류 → 제품 페이지 → 그 페이지 물질 필터 정합을 봤다 — 견적 폼이 박막 주문서 하나로 합쳐져 필터가 없어졌다)
//   ⑥ Evaporator 전용(EVAPORATOR_ONLY): 라이브러리에 sputter 로 실재 · Sputter 선택지에 없음 ·
//      프리필 규칙(formProcessFor)이 Evaporator 로 보냄 · 나머지 소재는 기본 공정 그대로
//   ⑦ 견적 폼 제외(QUOTE_FORM_EXCLUDED, 12-09 OMO): 라이브러리에 실재 · 파생 옵션에 없음 ·
//      그 소재의 견적 링크(quoteParams)에 프리필 파라미터가 없음(빌드 결과가 있으면 소재 페이지 HTML 도 본다)
// 사용: node scripts/check-material-values.mjs [--dump]   (--dump = 파생 옵션 전수 표 출력)
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORDER_FORM_PATH } from '../src/lib/order-form.js';
import { localePath } from '../src/lib/site-path.js';
// 파생에 쓰는 함수 그대로 가져온다 — 검증이 별도 규칙을 다시 구현하면 게이트가 아니라 사본이 된다.
import { materialValue, materialSortKey, VALUE_EXCEPTIONS, MERGED_FORMS, LEGACY_ALIASES, DISPLAY_LABELS, materialLabel, SYSTEM_TO_PROCESS, EVAPORATOR_ONLY, formProcessFor, QUOTE_FORM_EXCLUDED, quoteParams } from '../src/lib/material-value.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MAT_DIR = join(ROOT, 'src/content/materials');

let bad = 0;
const fail = (msg) => { console.error('  ✗', msg); bad++; };

// ── BASELINE: 0907b 개편 직전 processes.ts 에 손으로 적혀 있던 증착 물질 목록 ──────
// (커밋 2aa08ef 기준. 파생이 이 목록을 100% 재현해야 한다. 줄이지도 바꾸지도 말 것 —
//  이 배열은 "이미 세상에 나간 문자열"의 기록이다.)
const BASELINE = {
  Sputter: [
    'Al', 'AlN', 'AlScN', 'Au', 'Bi', 'Cr', 'Hf', 'HfO2', 'IGZO', 'ITO',
    'Mo', 'Pt', 'Sc', 'Si', 'SiN', 'SiO2', 'Ta2O5', 'Ti', 'TiN', 'TiO2',
    'VO2', 'W', 'ZnO',
  ],
  ALD: ['Al2O3', 'HfO2', 'TiO2'],
};
// 폼 공정 이름 ↔ 라이브러리 system — material-value.js 의 SYSTEM_TO_PROCESS 를 뒤집어 쓴다(사본을 두지 않는다)
const SYSTEMS = Object.fromEntries(Object.entries(SYSTEM_TO_PROCESS).map(([sys, proc]) => [proc, sys]));
const isEvapOnly = (value) => EVAPORATOR_ONLY.includes(value);
const isExcluded = (value) => QUOTE_FORM_EXCLUDED.includes(value);

// ── 라이브러리 적재 (Astro 없이 파일에서 직접) ────────────────────────────
const library = readdirSync(MAT_DIR)
  .filter((f) => f.endsWith('.json'))
  .map((f) => ({ id: f.replace(/\.json$/, ''), ...JSON.parse(readFileSync(join(MAT_DIR, f), 'utf8')) }));

// processes.ts 의 fromLibrary() 와 같은 순서·중복·골라내기 규칙(견적 폼 제외 목록을 건너뛰는 것까지)
function derive(system, pick = () => true) {
  const seen = new Set();
  const out = [];
  for (const m of library) {
    if (m.system !== system) continue;
    const value = materialValue(m.formula);
    if (isExcluded(value)) continue;
    if (!pick(value)) continue;
    if (seen.has(value)) { out.push({ id: m.id, formula: m.formula, value, category: m.category, dup: true }); continue; }
    seen.add(value);
    out.push({ id: m.id, formula: m.formula, value, category: m.category, dup: false });
  }
  out.sort((a, b) => materialSortKey(a.value).localeCompare(materialSortKey(b.value), 'en'));
  return out;
}

// Sputter 는 Evaporator 전용 물질을 뺀다(processes.ts 와 같다). 빠진 것은 Evaporator 로 간다.
const derived = Object.fromEntries(Object.entries(SYSTEMS).map(([proc, sys]) =>
  [proc, derive(sys, proc === 'Sputter' ? (v) => !isEvapOnly(v) : undefined)]));
const evapRouted = derive('sputter', isEvapOnly);

console.log('· 견적 폼 소재 value 게이트');

// ① 기존 value 전수 일치
for (const [proc, values] of Object.entries(BASELINE)) {
  const have = new Set(derived[proc].filter((m) => !m.dup).map((m) => m.value));
  const missing = values.filter((v) => !have.has(v));
  if (missing.length) {
    fail(`${proc}: 기존 value 가 파생되지 않음 → ${missing.join(', ')}`
      + ` (material-value.js 의 VALUE_EXCEPTIONS 를 확인할 것)`);
  } else {
    console.log(`  ✓ ${proc}: 기존 value ${values.length}종 전부 일치`);
  }
}

// ② 라이브러리 소재 중 옵션 누락
// 중복으로 표시됐어도 MERGED_FORMS 에 명시 등록된 표기는 같은 value 의 선택지로 흡수된 것이다(예: β-W → W).
const mergedFormulas = new Set(Object.values(MERGED_FORMS).flat());
const optioned = new Set([...Object.values(derived).flat(), ...evapRouted].filter((m) => !m.dup || mergedFormulas.has(m.formula)).map((m) => m.id));
// 폼에 대응 공정이 없는 system 이 라이브러리에 생기면(예: evaporator 를 별도 system 으로 추가) 여기서 멈춘다.
const orphanSystems = [...new Set(library.map((m) => m.system))].filter((s) => !Object.values(SYSTEMS).includes(s));
if (orphanSystems.length) fail(`라이브러리에 대응 폼 공정이 없는 system: ${orphanSystems.join(', ')}`);
// 빠져도 되는 것은 견적 폼 제외 목록(QUOTE_FORM_EXCLUDED)에 적힌 value 뿐이다 — 그 밖의 누락은 그대로 실패.
const notInOptions = library.filter((m) => !optioned.has(m.id) && !isExcluded(materialValue(m.formula)));
const excludedInLib = library.filter((m) => isExcluded(materialValue(m.formula)));
if (notInOptions.length) {
  fail(`옵션에 없는 라이브러리 소재 ${notInOptions.length}종(제외 목록 밖): `
    + notInOptions.map((m) => `${m.id}/${m.formula}`).join(', '));
} else {
  console.log(`  ✓ 라이브러리 ${library.length}종 중 ${library.length - excludedInLib.length}종 옵션에 포함`
    + ` (빠진 것 = 제외 목록 ${excludedInLib.map((m) => `${m.id}/${m.formula}`).join(', ') || '없음'})`);
}

// ③ 같은 방식 안 중복
// 단, MERGED_FORMS 에 "여러 표기 → 한 value" 로 명시 등록한 묶음은 허용한다(그 외 중복은 그대로 실패).
for (const [value, forms] of Object.entries(MERGED_FORMS)) {
  const inLib = library.filter((m) => m.system === 'sputter' || m.system === 'ald')
    .filter((m) => materialValue(m.formula) === value);
  const libForms = new Set(inLib.map((m) => m.formula));
  const missing = forms.filter((f) => !libForms.has(f));
  const unregistered = [...libForms].filter((f) => !forms.includes(f));
  if (missing.length) fail(`MERGED_FORMS['${value}'] 에 등록됐지만 라이브러리에 없는 표기: ${missing.join(', ')}`);
  if (unregistered.length) fail(`'${value}' 로 묶이는데 MERGED_FORMS 에 등록되지 않은 표기: ${unregistered.join(', ')}`);
  for (const f of forms) if (materialValue(f) !== value) fail(`MERGED_FORMS: materialValue('${f}') = '${materialValue(f)}' ≠ '${value}'`);
}
for (const [proc, list] of Object.entries(derived)) {
  const dups = list.filter((m) => m.dup && !mergedFormulas.has(m.formula));
  if (dups.length) fail(`${proc}: 화학식 중복 → ${dups.map((m) => `${m.id}/${m.formula}`).join(', ')}`);
}

// ④ 죽은 예외 (라이브러리 어디에서도 그 정규화 결과가 나오지 않는 예외 항목)
const normalized = new Set(library.map((m) => m.formula.replace(/[₀-₉ₓ]/g, (c) =>
  ({ '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9', 'ₓ': 'x' })[c] ?? c)));
const deadExceptions = Object.keys(VALUE_EXCEPTIONS).filter((k) => !normalized.has(k));
for (const key of deadExceptions) fail(`쓰이지 않는 예외: VALUE_EXCEPTIONS['${key}'] — 대응 소재가 라이브러리에 없다`);
if (!deadExceptions.length) console.log(`  ✓ 예외표 ${Object.keys(VALUE_EXCEPTIONS).length}건 전부 실제 사용`);

// ④-b 옛 링크 별칭 — 이미 나간 ?material= 링크 호환용. 현재 라이브러리에서는 나오지 않는 문자열이어야 한다.
{
  const optionValues = new Set([...Object.values(derived).flat(), ...evapRouted].map((m) => m.value));
  const aliasEntries = Object.entries(LEGACY_ALIASES);
  let aliasBad = 0;
  for (const [key, target] of aliasEntries) {
    if (normalized.has(key)) { fail(`옛 링크 별칭 '${key}' 가 현재 라이브러리 소재와 겹침 — VALUE_EXCEPTIONS 로 옮길 것`); aliasBad++; }
    if (!optionValues.has(target)) { fail(`옛 링크 별칭 '${key}' → '${target}' 가 파생 옵션(Sputter/ALD/Evaporator)에 없음`); aliasBad++; }
    if (materialValue(key) !== target) { fail(`materialValue('${key}') = '${materialValue(key)}' — 별칭 '${target}' 를 반환해야 함`); aliasBad++; }
  }
  if (!aliasBad) console.log(`  ✓ 옛 링크 별칭 ${aliasEntries.length}종(${aliasEntries.map(([k, v]) => `${k}→${v}`).join(', ')}) — 현재 옵션에 존재`);
}

// ④-c 표시 이름 — 화면 글자(label)는 라이브러리 표기(아래첨자만 ASCII 화한 formula) 그대로여야 하고,
//      DISPLAY_LABELS 의 키는 실제 옵션 value 여야 한다(죽은 라벨 방지).
{
  const SUB = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9', 'ₓ': 'x' };
  const ascii = (f) => f.replace(/[₀-₉ₓ]/g, (c) => SUB[c] ?? c);
  const allValues = new Set([...Object.values(derived).flat(), ...evapRouted].map((m) => m.value));
  let labelBad = 0;
  for (const m of library) {
    const got = materialLabel(materialValue(m.formula));
    // 묶음(MERGED_FORMS)의 표기는 폼에서 value 그대로(예: α-W·β-W → W) 보인다.
    const want = mergedFormulas.has(m.formula) ? materialValue(m.formula) : ascii(m.formula);
    if (got !== want) { fail(`표시 이름 불일치: ${m.id} 라이브러리 '${m.formula}' → 화면 '${got}'`); labelBad++; }
  }
  for (const key of Object.keys(DISPLAY_LABELS)) {
    if (!allValues.has(key)) { fail(`쓰이지 않는 표시 이름: DISPLAY_LABELS['${key}'] — 그 value 의 옵션이 없다`); labelBad++; }
  }
  if (!labelBad) console.log(`  ✓ 표시 이름 ${library.length}종 = 라이브러리 표기`);
}

// ⑤ CTA 프리필 정합 — "링크는 열리는데 프리필만 안 되는" 조합을 막는다.
// 0907b 의 Si 가 그랬다(분류 필터가 소재를 드롭다운에서 지웠다). 12-10 부터 견적 폼은 박막 주문서 하나이고 필터가 없지만,
// 프리필은 formProcessFor 가 고른 공정(Sputter·ALD·Evaporator)의 선택지에 그 value 가 있어야 성공한다 — 그것을 소재마다 본다.
{
  let ctaBad = 0;
  const optionsOf = {
    Sputter: new Set(derived.Sputter.map((m) => m.value)),
    ALD: new Set(derived.ALD.map((m) => m.value)),
    Evaporator: new Set(evapRouted.map((m) => m.value)),
  };
  const linked = library.filter((m) => !isExcluded(materialValue(m.formula)));
  const miss = [];
  for (const m of linked) {
    const proc = formProcessFor(m.system, m.formula);
    const opts = optionsOf[proc];
    if (!opts || !opts.has(materialValue(m.formula))) miss.push(`${m.id}/${m.formula}(${m.system}) → ${proc || '(공정 없음)'}`);
  }
  if (miss.length) { fail(`프리필 링크가 가리키는 공정 선택지에 그 물질이 없다 ${miss.length}건: ${miss.join(', ')}`); ctaBad++; }
  // 빌드 결과가 있으면 소재 페이지(EN·KO)의 실제 프리필 링크가 전부 그 언어의 박막 주문서로 가는지 본다
  const DIST = join(ROOT, 'dist/client');
  let links = 0;
  if (existsSync(DIST)) {
    const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : e.name === 'index.html' ? [join(dir, e.name)] : []);
    for (const [loc, sub] of [['en', 'materials'], ['ko', 'ko/materials']]) {
      const want = localePath(loc, ORDER_FORM_PATH) + '?material=';
      const dir = join(DIST, sub);
      if (!existsSync(dir)) continue;
      for (const f of walk(dir)) {
        // ko 아래는 en 쪽 walk 에 섞이지 않는다(dist/client/materials 와 dist/client/ko/materials 는 다른 폴더)
        const html = readFileSync(f, 'utf8');
        for (const mm of html.matchAll(/href="([^"]*\?material=[^"]*)"/g)) {
          links++;
          const href = mm[1].replaceAll('&amp;', '&');
          if (!href.startsWith(want)) { fail(`${f.slice(ROOT.length)}: 프리필 링크가 박막 주문서(${want}…)가 아니다 → ${href}`); ctaBad++; }
        }
      }
    }
  }
  if (!ctaBad) {
    console.log(`  ✓ CTA 프리필 정합: 프리필 링크 ${linked.length}종 전부 해당 공정 드롭다운에 존재`
      + (library.length > linked.length ? ` (견적 폼 제외 ${library.length - linked.length}종은 프리필 없이 #quote — ⑦)` : '')
      + (links ? ` · 소재 페이지 프리필 링크 ${links}건 모두 박막 주문서` : ' (빌드 결과 없음 — HTML 확인 생략)'));
  }
}

// ⑥ Evaporator 전용 물질 — Sputter 에서 빼서 Evaporator 로 보내는 목록이 살아 있는지
{
  const libSputter = new Set(library.filter((m) => m.system === 'sputter').map((m) => materialValue(m.formula)));
  const dead = EVAPORATOR_ONLY.filter((v) => !libSputter.has(v));
  if (dead.length) fail(`EVAPORATOR_ONLY 에 있는데 라이브러리(sputter)에 없는 물질: ${dead.join(', ')} — 목록에서 빼거나 라이브러리를 확인할 것`);
  const leaked = derived.Sputter.filter((m) => isEvapOnly(m.value)).map((m) => m.value);
  if (leaked.length) fail(`Sputter 선택지에 남은 Evaporator 전용 물질: ${leaked.join(', ')}`);
  const wrongRoute = [];
  for (const m of library) {
    const want = m.system === 'sputter' && isEvapOnly(materialValue(m.formula)) ? 'Evaporator' : SYSTEM_TO_PROCESS[m.system];
    const got = formProcessFor(m.system, m.formula);
    if (got !== want) wrongRoute.push(`${m.id}/${m.formula}: ${got || '(없음)'} ≠ ${want}`);
  }
  if (wrongRoute.length) fail(`프리필 공정이 어긋난 소재 ${wrongRoute.length}종: ${wrongRoute.join(', ')}`);
  if (!dead.length && !leaked.length && !wrongRoute.length) {
    console.log(`  ✓ Evaporator 전용 ${EVAPORATOR_ONLY.length}종(${EVAPORATOR_ONLY.join(', ')}) — 라이브러리 실재 · Sputter 선택지에 없음 · 프리필 → Evaporator`);
  }
}

// ⑦ 견적 폼 제외 — 라이브러리에 실재 · 파생 옵션(Sputter/ALD/Evaporator)에 없음 · 견적 링크에 프리필 파라미터 없음
{
  let exBad = 0;
  const optionValues = new Set([...Object.values(derived).flat(), ...evapRouted].map((m) => m.value));
  // 직접 파생(제외를 건너뛰지 않은 결과)과도 대조한다 — derive 가 이미 건너뛰므로 위 집합만 보면 항상 통과한다.
  const libValues = new Set(library.map((m) => materialValue(m.formula)));
  for (const v of QUOTE_FORM_EXCLUDED) {
    if (!libValues.has(v)) { fail(`QUOTE_FORM_EXCLUDED '${v}' 가 라이브러리에 없다 — 목록에서 빼거나 라이브러리를 확인할 것`); exBad++; }
    if (optionValues.has(v)) { fail(`QUOTE_FORM_EXCLUDED '${v}' 가 견적 폼 선택지에 남아 있다`); exBad++; }
    for (const m of library.filter((x) => materialValue(x.formula) === v)) {
      const q = quoteParams(m.system, m.formula);
      if (/[?&](material|system)=/.test(q)) { fail(`${m.id}/${m.formula}: 견적 링크에 프리필 파라미터가 붙는다 → ${q}`); exBad++; }
    }
  }
  // processes.ts 의 실제 파생 코드에도 같은 건너뛰기가 있는지(이 스크립트의 derive 사본만 고쳐진 채 통과하지 않게)
  const procSrc = readFileSync(join(ROOT, 'src/lib/processes.ts'), 'utf8');
  if (!/QUOTE_FORM_EXCLUDED\.includes\(value\)\)\s*continue/.test(procSrc)) {
    fail('src/lib/processes.ts fromLibrary 가 QUOTE_FORM_EXCLUDED 를 건너뛰지 않는다'); exBad++;
  }
  // 빌드 결과가 있으면 소재 페이지 HTML 의 실제 링크도 본다(npm run verify 는 build 뒤에 돈다)
  const DIST = join(ROOT, 'dist/client');
  let scanned = 0;
  if (existsSync(DIST)) {
    const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : e.name === 'index.html' ? [join(dir, e.name)] : []);
    const pages = [join(DIST, 'materials'), join(DIST, 'ko/materials')].filter(existsSync).flatMap(walk);
    for (const f of pages) {
      const html = readFileSync(f, 'utf8');
      scanned++;
      for (const v of QUOTE_FORM_EXCLUDED) {
        if (html.includes(`material=${encodeURIComponent(v)}&`)) { fail(`${f.slice(ROOT.length)}: '${v}' 프리필 링크가 남아 있다`); exBad++; }
      }
    }
  }
  if (!exBad) {
    console.log(`  ✓ 견적 폼 제외 ${QUOTE_FORM_EXCLUDED.length}종(${QUOTE_FORM_EXCLUDED.join(', ')}) — 라이브러리 실재 · 선택지에 없음 · 견적 링크에 프리필 없음`
      + (scanned ? ` (소재 페이지 ${scanned}개 HTML 확인)` : ' (빌드 결과 없음 — HTML 확인 생략)'));
  }
}

// ── --dump: 파생 옵션 전수 표 ────────────────────────────────────
if (process.argv.includes('--dump')) {
  console.log(`\n[Evaporator ← 라이브러리] ${evapRouted.map((m) => m.value).join(', ')} (+ processes.ts EXTRAS 의 손 관리 목록)`);
  for (const [proc, list] of Object.entries(derived)) {
    const byCat = {};
    for (const m of list) (byCat[m.category] ??= []).push(m);
    console.log(`\n[${proc}] ${list.length}종`);
    for (const [cat, items] of Object.entries(byCat)) {
      console.log(`  ${cat} (${items.length}): ${items.map((m) => m.value).join(', ')}`);
    }
    const changed = list.filter((m) => m.value !== m.formula);
    console.log(`  정규화로 표기가 바뀐 것 ${changed.length}종: `
      + changed.map((m) => `${m.formula}→${m.value}`).join(', '));
    const added = list.filter((m) => !(BASELINE[proc] ?? []).includes(m.value));
    console.log(`  기존 목록에 없던 신규 ${added.length}종: ${added.map((m) => m.value).join(', ')}`);
  }
}

if (bad) {
  console.error(`\n소재 value 게이트 실패: ${bad}건 — 파생 규칙이 기존 value 를 바꾸거나 프리필 링크를 끊고 있다. 멈춘다.`);
  process.exit(1);
}
console.log('· 소재 value 게이트 통과');
