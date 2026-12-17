// scripts/test-auto-post-gates.mjs — 자동 게시가 커밋할 수 있는 글이 Cloudflare 빌드(npm run build && npm run verify)를 깨지 않는가.
//
// 왜: 2026-12-17 운영 Worker(api/linkedin/ingest)의 첫 실제 커밋(2dc5007) 뒤 Cloudflare 빌드가 실패했다 — verify 의 일부가
//   "블로그 글은 사람이 검수·stamp 한 커밋으로만 늘어난다"고 가정했다(글 수 고정값 · 저장소 기록 파일 의존). 그 뒤로 main 은
//   어떤 커밋도 배포되지 않는 상태가 됐다. 이 테스트는 그런 가정이 다시 들어오면 먼저 실패한다.
//
// 표본: scripts/lib/auto-post-samples.mjs 가 실제 ingest.ts 에 LinkedIn 글 14편(요청 5번, 배포 없이 연속)을 넣어 GitHub 에 올라갈
//   JSON 을 그대로 받는다 — 정상 · 마크다운/HTML 모양 글자 · 번역 실패(원문 그대로, EN·KO) · 숫자 불일치 · 박막 용어 불일치 ·
//   리포스트 2편(같은 날) · 긴 제목 · 앞 요청과 같은 제목 · 아주 짧은 글 · 드문 문자 · 아주 긴 한국어 글 · EN·KO 같은 긴 제목 · 슬래시 없는 사이트 주소.
//
//   ① 표본마다 — 글 내용에 좌우되는 규칙을 같은 함수로 확인한다:
//      블로그 스키마(content.config.ts 와 같은 모듈) · 금지 문자열(check-chat-guard·mail-guard·secret-bundle 기준) · 파일 직렬화 ·
//      임베드 주소(test-linkedin-embed) · 본문 속 사이트 링크가 정식 주소(check-internal-links) · 검색 설명 60자 이상(check-seo-markup) · 160자 이하(check-meta-descriptions) ·
//      페이지 <title> 이 다른 블로그 페이지와 겹치지 않음(check-page-titles ③) · slug 형식 · 번역 메모리 빌드 하한 ·
//      다음 요청에서 중복으로 잡힘 · 기준 글 목록에 섞이지 않음
//   ② "자동 게시 커밋 직후의 저장소"(기존 글 + 표본)를 임시 폴더에 꾸며, 블로그 글을 읽는 verify 스크립트
//      (test-blog-markdown · test-linkedin-embed · test-linkedin-ingest)를 그대로 다시 돌린다 — 모두 통과해야 한다.
//   빌드 결과(dist)를 읽는 게이트(check-page-titles · check-meta-descriptions · check-seo-markup · check-structured-data ·
//   check-aux-text-lang · check-internal-links · check-secret-bundle 등)는 빌드가 필요해 여기서 돌리지 않는다 — ① 이 그 규칙을
//   같은 함수로 보고, 2026-12-17 에 이 표본으로 Cloudflare 모드 전체 빌드 + verify 를 돌려 통과를 확인했다.
//   다시 확인하려면: node scripts/test-auto-post-gates.mjs --write <폴더> 로 표본 JSON 을 꺼내 저장소 사본의 src/content/blog 에 넣고
//   WORKERS_CI=1 WORKERS_CI_BRANCH=<main 아님> npm run build && npm run verify.
//
// 네트워크·비밀값 없이 돈다. 저장소 파일은 바꾸지 않는다(임시 폴더만 쓴다).
import { mkdtempSync, rmSync, readdirSync, mkdirSync, symlinkSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { generateAutoPostSamples, SAMPLE_DEFS, withoutSamples } from './lib/auto-post-samples.mjs';
import { loadBlogFiles, BASELINE_SLUGS, BLOG_DIR } from './lib/blog-baseline.mjs';
import * as L from '../src/lib/linkedin-ingest.js';
import { buildTmRows, selectTmExamples, TM_MIN_ROWS, TM_K } from '../src/lib/linkedin-tm.js';
import { blogSchema } from '../src/lib/blog-schema.js';
import { contentGuardViolations, BUNDLE_SECRET_NAMES, BUILD_ONLY_NAMES } from '../src/lib/source-guard.js';
import { blogMetaDescription, blogPageTitle, MIN_DESC } from '../src/lib/blog-meta.js';
import { toLinkedInEmbed, linkedInUrnOf } from '../src/lib/linkedin-embed.js';
import { renderBlogMarkdown, canonicalSiteHref } from '../src/lib/blog-markdown.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
let total = 0, failed = 0;
function eq(label, got, want) {
  total++;
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failed++;
    console.error(`  ✗ ${label}\n      기대: ${JSON.stringify(want)}\n      실제: ${JSON.stringify(got)}`);
  }
}
const ok = (label, cond, detail) => eq(label + (detail && !cond ? ` — ${detail}` : ''), !!cond, true);

const existing = withoutSamples(loadBlogFiles()); // 시험 사본(표본을 넣은 저장소)에서도 같은 결과
// 표본을 만드는 동안 ingest 가 남기는 경고·오류 로그(의도한 번역 실패 등)는 숨긴다 — 결과는 아래 검사로 본다
const quiet = async (fn) => { const w = console.warn, e = console.error; console.warn = () => {}; console.error = () => {}; try { return await fn(); } finally { console.warn = w; console.error = e; } };
const { files: samples, problems } = await quiet(() => generateAutoPostSamples({ blogFiles: existing }));

const writeAt = process.argv.indexOf('--write');
if (writeAt >= 0) {
  const out = process.argv[writeAt + 1];
  if (!out) { console.error('--write <폴더> 가 필요하다'); process.exit(1); }
  mkdirSync(out, { recursive: true });
  for (const f of samples) writeFileSync(join(out, `${f.slug}.json`), f.content);
  console.log(`표본 ${samples.length}편 → ${out}`);
}

// ── 표본이 다 만들어졌는가 ──
eq('표본: 모든 요청이 전부 게시됨(대조·AI·스키마 등에서 막힌 글 없음)', problems, []);
eq('표본: 14종 모두', samples.map((f) => f.kind).sort(), SAMPLE_DEFS.flat().map((d) => d.kind).sort());
const byKind = Object.fromEntries(samples.map((f) => [f.kind, f.data]));
const sl = samples.find((f) => f.kind === 'same-long-title')?.data;
ok('표본 모양: EN·KO 같은 긴 제목 → 세로줄 제거 · 두 페이지 <title> 이 다르게 골라짐', sl && !sl.title.includes('|') && blogPageTitle(sl.title, false) !== blogPageTitle(sl.title_ko, true), JSON.stringify([sl?.title, sl?.title_ko]));
eq('표본 모양: 번역 실패 → 번역 칸에 원문(EN·KO) · 숫자 불일치 → 원문 · 용어만 → AI 번역 유지', [
  byKind.untranslated?.body === byKind.untranslated?.body_ko,
  byKind['ko-untranslated']?.body === byKind['ko-untranslated']?.body_ko,
  byKind.numbers?.body === byKind.numbers?.body_ko,
  /얇은 필름/.test(byKind.terms?.body_ko ?? ''),
], [true, true, true, true]);

// ── ① 표본마다 규칙 ──
const all = [...existing, ...samples.map((f) => ({ slug: f.slug, data: f.data }))];
// 페이지 <title>(EN·KO) — BlogPost.astro 와 같은 계산(blogPageTitle). 사이트맵 전체에서 겹치면 check-page-titles ③ 이 실패한다.
const pageTitles = new Map();
const dupTitles = [];
for (const { slug, data: d } of all) {
  for (const [t, isKo] of [[d.title, false], [d.title_ko ?? d.title, true]]) {
    const pt = blogPageTitle(t, isKo);
    const where = `${isKo ? '/ko' : ''}/blog/${slug}/`;
    if (pageTitles.has(pt)) dupTitles.push(`${where} = ${pageTitles.get(pt)} (${pt})`); else pageTitles.set(pt, where);
  }
}
eq('페이지 <title>: 기존 글 + 표본의 블로그 페이지(EN·KO)끼리 겹치지 않는다', dupTitles, []);
const existingSlugs = new Set(existing.map((f) => f.slug));
for (const f of samples) {
  const d = f.data, tag = `${f.kind}(${f.slug})`;
  ok(`${tag}: 블로그 스키마 통과`, blogSchema.safeParse(d).success);
  eq(`${tag}: 금지 문자열 없음`, contentGuardViolations(f.content), []);
  ok(`${tag}: 파일 = 2칸 들여쓰기 JSON · 끝 줄바꿈 없음`, f.content === JSON.stringify(d, null, 2));
  ok(`${tag}: 경로·slug 형식 · 기존 글과 안 겹침`, f.path === `${BLOG_DIR}/${f.slug}.json` && L.SLUG_RE.test(f.slug) && !existingSlugs.has(f.slug));
  ok(`${tag}: 임베드 주소 · 글별 높이 필드 없음`, String(toLinkedInEmbed(d.linkedinUrl) ?? '').endsWith('?collapsed=1') && !Object.keys(d).some((k) => /^embedHeight/.test(k)));
  for (const isKo of [false, true]) {
    const desc = blogMetaDescription({ title: isKo ? d.title_ko : d.title, excerpt: isKo ? d.excerpt_ko : d.excerpt, bodyMd: isKo ? d.body_ko : d.body, isKo });
    ok(`${tag} ${isKo ? 'KO' : 'EN'}: 검색 설명 ${MIN_DESC}자 이상 · 160자 이하`, desc.length >= MIN_DESC && [...desc].length <= 160, `${desc.length}자`);
  }
  for (const k of ['body', 'body_ko']) {
    const bad = [...renderBlogMarkdown(d[k]).matchAll(/\shref="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, '&')).filter((h) => canonicalSiteHref(h) !== h);
    eq(`${tag} ${k}: 사이트 안 링크는 정식 주소(끝 슬래시 — check-internal-links)`, bad, []);
  }
  ok(`${tag}: 기준 글 목록에 없다(사람 번역 기준 회귀에 섞이지 않음)`, !BASELINE_SLUGS.includes(f.slug));
}
// 번역 메모리: 자동 게시 글이 섞여도 빌드 하한(astro.config.mjs)을 넘고, 표본마다 예시 k편을 고를 수 있다
const tm = buildTmRows(all);
ok(`번역 메모리: 기존 글 + 표본 → ${TM_MIN_ROWS}편 이상(빌드가 멈추지 않음)`, tm.length >= TM_MIN_ROWS, `${tm.length}`);
ok('번역 메모리: 표본마다 예시 3편', samples.filter((f) => f.data.body).every((f) => selectTmExamples(tm, { source: f.data.body, srcLang: 'en', excludeSlugs: [f.slug] }).examples.length === TM_K));
// 배포 뒤 다음 요청: 표본 글은 빌드 때 목록에 들어가 같은 글로 잡힌다(두 번 게시 안 됨)
const known = L.indexFromRows(all.map(({ slug, data: d }) => ({ slug, title: d.title, title_ko: d.title_ko, url: d.url, linkedinUrl: d.linkedinUrl })));
ok('다음 요청: 표본 글은 모두 중복으로 잡힌다', samples.every((f) => { const id = linkedInUrnOf(f.data.url)?.id; return !!L.isDuplicate({ id, ts: L.urnTimeMs(id) }, known); }));

// 번들 비밀값 게이트(check-secret-bundle ②): 블로그 본문은 번역 메모리로 dist/server 에 실린다 — 비밀값 이름 + 값 모양의 글은
//   커밋 전에 막혀야 한다. 게이트의 이름 목록을 그 파일에서 읽어 자동 게시 검사(source-guard)의 목록과 같은지, 하나씩 잡는지 본다.
{
  const src = readFileSync(join(ROOT, 'scripts/check-secret-bundle.mjs'), 'utf8');
  const names = [...(/const SECRET_NAMES = \[([\s\S]*?)\];/.exec(src)?.[1] ?? '').matchAll(/'([A-Z0-9_]+)'/g)].map((m) => m[1]);
  eq('번들 비밀값: 게이트 이름 목록 = 자동 게시 검사 이름 목록', [...BUNDLE_SECRET_NAMES].sort(), [...names].sort());
  const miss = names.filter((n) => !contentGuardViolations(`${n}: 'v1'`).length || !contentGuardViolations(`${n} ?? 'v1'`).length || !contentGuardViolations(JSON.stringify({ body: `${n}: "v1"` })).length);
  eq('번들 비밀값: 이름마다 NAME: \'값\' · NAME ?? \'값\' · JSON 안 "값" 을 잡는다', miss, []);
  // ④ 빌드 전용 변수 이름은 src 어디에도(블로그 JSON 포함) 있으면 안 된다 — 이름만 있어도 커밋 전에 막는다
  const buildOnly = [...(/const BUILD_ONLY_NAMES = \[([^\]]*)\]/.exec(src)?.[1] ?? '').matchAll(/'([A-Z0-9_]+)'/g)].map((m) => m[1]);
  eq('빌드 전용 변수: 게이트 목록 = 자동 게시 검사 목록 · 이름만 있어도 막음', [[...BUILD_ONLY_NAMES].sort(), buildOnly.every((n) => contentGuardViolations(`see ${n} docs`).includes('build-only-name'))], [[...buildOnly].sort(), true]);
  // 이름만 적은 글은 이 항목에 걸리지 않는다(구글챗·메일 이름 일부는 이름만으로도 다른 항목에 걸린다 — 기존 기준 그대로)
  const shape = (t) => contentGuardViolations(t).includes('bundle-secret-shape');
  ok('번들 비밀값: 이름만 적은 글(빈 값 · 설명 문장)은 값 모양으로 보지 않는다', names.every((n) => !shape(`${n}: ''`) && !shape(`rotate the ${n} monthly`)));
}

// ── ② 블로그 글을 읽는 verify 스크립트를 "자동 게시 커밋 직후" 상태로 다시 돌린다 ──
const T = mkdtempSync(join(tmpdir(), 'vanam-autopost-'));
try {
  const SKIP = new Set(['src', '.git', 'dist', '.astro', '.wrangler']);
  for (const e of readdirSync(ROOT)) if (!SKIP.has(e)) symlinkSync(join(ROOT, e), join(T, e));
  mkdirSync(join(T, 'src/content/blog'), { recursive: true });
  for (const e of readdirSync(join(ROOT, 'src'))) if (e !== 'content') symlinkSync(join(ROOT, 'src', e), join(T, 'src', e));
  for (const e of readdirSync(join(ROOT, 'src/content'))) if (e !== 'blog') symlinkSync(join(ROOT, 'src/content', e), join(T, 'src/content', e));
  for (const { slug } of existing) copyFileSync(join(ROOT, BLOG_DIR, `${slug}.json`), join(T, BLOG_DIR, `${slug}.json`));
  for (const f of samples) writeFileSync(join(T, f.path), f.content);
  eq('임시 저장소: 기존 글 + 표본', readdirSync(join(T, BLOG_DIR)).filter((f) => f.endsWith('.json')).length, existing.length + samples.length);
  for (const script of ['test-blog-markdown.mjs', 'test-linkedin-embed.mjs', 'test-linkedin-ingest.mjs']) {
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts', script)], { cwd: T, encoding: 'utf8' });
    const out = `${r.stdout}\n${r.stderr}`.split('\n').filter((l) => !l.startsWith('[linkedin-ingest]')).join('\n').trim();
    ok(`자동 게시 직후 상태: ${script} 통과`, r.status === 0, `종료 코드 ${r.status}\n${out.slice(-3000)}`);
  }
} finally {
  rmSync(T, { recursive: true, force: true });
}

if (failed) {
  console.error(`\n자동 게시 글 빌드 안전 테스트 실패 — ${failed}/${total}건.`);
  process.exit(1);
}
console.log(`✓ 자동 게시 글 빌드 안전 — ${total}건 통과 (표본 ${samples.length}편 · 스키마·금지 문자열·임베드·검색 설명·페이지 제목·번역 메모리 · 자동 게시 직후 상태로 글 읽는 verify 3종 재실행)`);
