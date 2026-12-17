// scripts/test-linkedin-ingest.mjs — LinkedIn 글 자동 게시(src/lib/linkedin-ingest.js · src/pages/api/linkedin/ingest.ts) 테스트
//
//   ① 순수 함수: 정규화 · little text · 번호→시각·KST 날짜 · 기준 시각 · 중복(±3초) · slug · 제목 · 요약 · 60자 보강 ·
//      숫자 검사(월 이름 예외) · 원문 언어 · 번역 언어 검사(53편 양방향 회귀) · AI 특수 문자 정리 · 금지 문자열 · 상수 시간 비교 · 스키마 · LinkedIn 대조 · AI 응답 읽기 ·
//      번역 메모리 예시 선택(결정성·상한·최근 글 대체·자기 제외·53편 회귀) · 지시문의 예시 방향 · 핵심 용어 검사(박막 — 53편 양방향 회귀)
//   ② 실제 수신 API 를 esbuild 로 묶어 돌린다 — 가짜: D1(linkedin_posts 한 표) · Workers AI · fetch(LinkedIn 임베드·GitHub) · 구글챗.
//      인증(503 미설정·32자 미만 / 401 / 405) · 형식(400·413) · 시험 모드(커밋·D1·알림 없음) · 한국어 원문 · 기존 글·±3초·기준 시각 ·
//      3건 제한 · GitHub 한 커밋(충돌 1회 재시도) · LinkedIn 대조 3종 · 번역 숫자 불일치 · 번역 안 됨(원문 그대로) · 용어만 어긋남(번역 유지) · 특수 문자 정리 ·
//      번역 메모리 예시 전달 · messages 대체 경로의 추출 옵션 · AI 한도 초과 · 리포스트 · 금지 문자열 ·
//      3회 실패 → failed · 동시 요청 표시
// 네트워크·비밀값 없이 돈다.
import { build } from 'esbuild';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as L from '../src/lib/linkedin-ingest.js';
import { blogSchema } from '../src/lib/blog-schema.js';
import { contentGuardViolations, WEBHOOK_HOST, CHAT_ON } from '../src/lib/source-guard.js';
import { blogMetaDescription } from '../src/lib/blog-meta.js';
import * as TM from '../src/lib/linkedin-tm.js';

let total = 0, failed = 0;
function eq(label, got, want) {
  total++;
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failed++;
    console.error(`  ✗ ${label}\n      기대: ${JSON.stringify(want)}\n      실제: ${JSON.stringify(got)}`);
  }
}
const ok = (label, cond, detail) => eq(label + (detail && !cond ? ` — ${detail}` : ''), !!cond, true);

// 실제 블로그 글(번역 메모리·회귀용) — astro.config.mjs 의 가상 모듈과 같은 입력
const BLOG_FILES = readdirSync('src/content/blog').filter((f) => f.endsWith('.json')).sort().map((f) => ({ slug: f.slice(0, -5), data: JSON.parse(readFileSync(`src/content/blog/${f}`, 'utf8')) }));
const TM_ROWS = TM.buildTmRows(BLOG_FILES);
// 실제 사례 — 운영 시험 2회에서 "박막" / "얇은 필름"으로 갈린 글(urn:li:share:7492381541113769985, 공개 임베드에서 읽은 원문)
const REAL_SRC = `✨ Thin films, now just a few clicks away.

We’re excited to introduce VanaM’s new and improved website!

Customers can now explore and place orders for specialty thin films and multistack structures more easily through our online platform.

Our goal is simple: make access to advanced thin-film solutions faster, easier, and more convenient for researchers, engineers, and technology teams.

🔬 Specialty Thin Films
🧩 Multistack Structures
💻 Easy Online Ordering
🌍 Worldwide Shipment
🌐 https://vanam.co.kr/

Visit our new website and discover how VanaM can support your next project.

#VanaM #ThinFilms #AdvancedMaterials #MaterialsScience #Semiconductor #ResearchAndDevelopment #Nanotechnology`;
const realKo = (term) => `✨ ${term}이 이제 몇 번의 클릭만으로 가능합니다.

VanaM의 새롭게 개선된 웹사이트를 소개하게 되어 기쁩니다!

이제 고객 여러분은 온라인 플랫폼을 통해 특수 ${term}과 멀티스택 구조를 더 쉽게 살펴보고 주문하실 수 있습니다.

저희의 목표는 간단합니다. 연구자, 엔지니어, 기술 팀이 첨단 ${term} 솔루션을 더 빠르고 쉽고 편리하게 이용하실 수 있도록 하는 것입니다.

🔬 특수 ${term}
🧩 멀티스택 구조
💻 간편한 온라인 주문
🌍 전 세계 배송
🌐 https://vanam.co.kr/

새 웹사이트를 방문하셔서 VanaM이 여러분의 다음 프로젝트를 어떻게 지원할 수 있는지 확인해 보세요.

#VanaM #ThinFilms #AdvancedMaterials #MaterialsScience #Semiconductor #ResearchAndDevelopment #Nanotechnology`;

// ══ ① 순수 함수 ══════════════════════════════════════════════════════════════
// 정규화 — Posts API 키 · Make 표시 이름 · 모르는 키 무시
{
  const api = L.normalizePost({ id: 'urn:li:share:1', author: L.ORG_URN, commentary: 'Hi', visibility: 'PUBLIC', lifecycleState: 'PUBLISHED', publishedAt: 1765800000000, extra: 1 });
  eq('정규화: Posts API 키', api, { urn: 'urn:li:share:1', author: L.ORG_URN, commentary: 'Hi', visibility: 'PUBLIC', lifecycleState: 'PUBLISHED', publishedAt: 1765800000000, isReshare: false });
  const make = L.normalizePost({ 'Post ID': 'urn:li:ugcPost:2', 'Author ID': L.ORG_URN, 'Post Text': 'Yo', Visibility: 'public', 'Lifecycle State': 'Published', 'Published at': '2026-12-15T00:00:00Z', 'Reshare Context': { parent: 'urn:li:share:9' } });
  eq('정규화: Make 표시 이름(대소문자 무시)', [make.urn, make.author, make.commentary, make.visibility, make.lifecycleState, make.publishedAt, make.isReshare], ['urn:li:ugcPost:2', L.ORG_URN, 'Yo', 'PUBLIC', 'PUBLISHED', Date.parse('2026-12-15T00:00:00Z'), true]);
  eq('정규화: 객체 아님 → null', [L.normalizePost(null), L.normalizePost('x'), L.normalizePost([1])], [null, null, null]);
  eq('정규화: 빈 reshareContext 는 리포스트 아님', L.normalizePost({ id: 'x', reshareContext: {} }).isReshare, false);
  eq('본문 모양: {"posts":[…]} · 최상위 배열 · 그 밖 null', [L.extractPosts({ posts: [1] }), L.extractPosts([2]), L.extractPosts({ data: [] }), L.extractPosts('x')], [[1], [2], null, null]);
}
// 처리 대상
{
  const base = { urn: 'urn:li:share:123', author: L.ORG_URN, commentary: '', visibility: 'PUBLIC', lifecycleState: 'PUBLISHED', publishedAt: null, isReshare: false };
  eq('대상: 정상', L.eligibility(base), { ok: true, kind: 'share', id: '123' });
  eq('대상: 사유들', [
    L.eligibility(null).reason, L.eligibility({ ...base, urn: '' }).reason, L.eligibility({ ...base, urn: 'urn:li:comment:1' }).reason,
    L.eligibility({ ...base, urn: 'urn:li:share:12a' }).reason, L.eligibility({ ...base, author: 'urn:li:person:1' }).reason,
    L.eligibility({ ...base, author: '' }).reason, L.eligibility({ ...base, visibility: 'CONNECTIONS' }).reason,
    L.eligibility({ ...base, lifecycleState: 'DRAFT' }).reason, L.eligibility({ ...base, lifecycleState: '' }).reason,
  ], ['not_object', 'missing_id', 'bad_id', 'bad_id', 'other_author', 'missing_author', 'not_public', 'not_published', 'missing_lifecycle_state']);
  eq('대상: ugcPost·activity 도 받는다', [L.eligibility({ ...base, urn: 'urn:li:ugcPost:5' }).ok, L.eligibility({ ...base, urn: 'urn:li:activity:5' }).ok], [true, true]);
}
// 번호 → 시각 · KST 날짜 · 기준 시각
{
  const last = L.urnTimeMs('7460128869891608576'); // 기존 마지막 글 selectusa-summit-2026-thank-you
  eq('번호→시각(기존 마지막 글)', [last, new Date(last).toISOString()], [1778633325074, '2026-05-13T00:48:45.074Z']);
  eq('기준 시각 = 2026-05-13T09:48:46+09:00', L.CUTOFF_MS, Date.parse('2026-05-13T09:48:46+09:00'));
  eq('기준 시각: 마지막 글은 제외 · 기준 시각부터 포함', [L.isAfterCutoff(last), L.isAfterCutoff(L.CUTOFF_MS), L.isAfterCutoff(L.CUTOFF_MS - 1), L.isAfterCutoff(NaN)], [false, true, false, false]);
  eq('KST 날짜: UTC 15:00 은 다음 날', [L.kstDateOf(Date.parse('2026-12-15T14:59:59Z')), L.kstDateOf(Date.parse('2026-12-15T15:00:00Z'))], ['2026-12-15', '2026-12-16']);
  eq('번호가 아니면 NaN', Number.isNaN(L.urnTimeMs('abc')), true);
}
// 중복 ±3초
{
  const known = [{ id: '100', ts: 1_000_000 }];
  eq('중복: 같은 번호', !!L.isDuplicate({ id: '100', ts: 9 }, known), true);
  eq('중복: ±3초 안(3000ms) · 밖(3001ms)', [!!L.isDuplicate({ id: '1', ts: 1_003_000 }, known), !!L.isDuplicate({ id: '1', ts: 996_999 }, known), !!L.isDuplicate({ id: '1', ts: 1_003_001 }, known)], [true, false, false]);
  const rows = readdirSync('src/content/blog').filter((f) => f.endsWith('.json')).map((f) => ({ slug: f.slice(0, -5), ...JSON.parse(readFileSync(`src/content/blog/${f}`, 'utf8')) }));
  const idx = L.indexFromRows(rows);
  // 글 수는 자동 게시로 계속 늘어난다 — 고정 개수 대신 "색인의 번호 있는 글 = 파일에서 직접 센 번호 있는 글"(색인이 빠뜨리거나 더하지 않음)
  //   + 사람이 검수한 기준 글 52편(번호 있음) 이상. 번호는 url·linkedinUrl 의 urn:li:(share|ugcPost|activity):숫자 를 정규식으로 따로 센다.
  const withUrn = rows.filter((r) => [r.url, r.linkedinUrl].some((u) => /urn:li:(?:share|ugcPost|activity):\d+/.test(String(u ?? '')))).map((r) => r.slug).sort();
  const idxSlugs = [...new Set(idx.filter((k) => k.id).map((k) => k.slug))].sort();
  eq('기존 목록: linkedin 번호가 있는 글 = 파일에서 센 글(색인 누락·추가 없음)', idxSlugs, withUrn);
  eq('기존 목록: 번호 있는 글이 기준 52편 이상', idxSlugs.length >= 52, true);
  eq('기존 목록: share 로 온 같은 글(시각 1초 차)도 중복', !!L.isDuplicate({ id: '7460128869891608577', ts: 1778633326000 }, idx), true);
}
// little text
eq('little text: 멘션·해시태그·이스케이프·줄바꿈', L.littleTextToPlain('Thanks @[SelectUSA](urn:li:organization:123) and @[A\\(B\\)](urn:li:person:x)!\r\n\r\n\r\n\r\nSee you {hashtag|\\#|CES2026} \\#booth 60643 \\(Hall B\\) \\*wow\\*  \n#VanaM'),
  'Thanks SelectUSA and A(B)!\n\nSee you #CES2026 #booth 60643 (Hall B) *wow*\n#VanaM');
eq('little text: 이모지 유지 · 빈 값', [L.littleTextToPlain('🚀 Go\n📍 Booth'), L.littleTextToPlain(undefined), L.littleTextToPlain('  ')], ['🚀 Go\n📍 Booth', '', '']);
// 원문 언어
eq('원문 언어', [L.detectLang('Hello world #CES2026'), L.detectLang('반암이 CES 2026에 참가합니다 #CES2026 #VanaM'), L.detectLang(''), L.detectLang('Hello 안녕 world wide web everyone')], ['en', 'ko', 'en', 'en']);
// 요약 — 기존 글 규칙
{
  eq('요약: 첫 줄', L.excerptOf('\n**Day 1!**\nmore\n\nnext'), 'Day 1!');
  const long = 'a'.repeat(158) + ' bcd efg';
  eq('요약: 160자 넘으면 160자 + …(끝 공백 정리)', L.excerptOf(long), 'a'.repeat(158) + ' b…');
  const thank = JSON.parse(readFileSync('src/content/blog/selectusa-summit-2026-thank-you.json', 'utf8'));
  eq('요약: 기존 글과 같은 결과(EN·KO)', [L.excerptOf(thank.body), L.excerptOf(thank.body_ko)], [thank.excerpt, thank.excerpt_ko]);
}
// 검색 설명 60자 보강
{
  const r1 = L.ensureMetaDescription({ title: 'T', excerpt: 'Short.', body: 'Short.\n\n' + 'This body is long enough to be used as the meta description on its own. '.repeat(2), isKo: false, date: '2026-12-16' });
  eq('60자: 본문이 길면 그대로', [r1.ok, r1.excerpt, r1.steps], [true, 'Short.', []]);
  const r2 = L.ensureMetaDescription({ title: 'Thank You, Everyone at CES', excerpt: 'Thanks!', body: 'Thanks!', isKo: false, date: '2026-12-16' });
  eq('60자: 제목 → 날짜(영문 형식)', [r2.ok, r2.steps, r2.excerpt], [true, ['title', 'date'], 'Thank You, Everyone at CES — Thanks! (LinkedIn, December 16, 2026)']);
  const r3 = L.ensureMetaDescription({ title: '감사합니다', excerpt: '감사!', body: '감사!', isKo: true, date: '2026-12-16' });
  eq('60자: 한국어 날짜 형식 · 그래도 짧으면 고정 문장', [r3.ok, r3.steps, r3.excerpt], [true, ['title', 'date', 'sentence'], '감사합니다 — 감사! (LinkedIn, 2026년 12월 16일) VanaM Inc.의 LinkedIn 소식입니다.']);
  ok('60자: 결과는 BlogPost 와 같은 계산으로 60자 이상', blogMetaDescription({ title: '감사합니다', excerpt: r3.excerpt, bodyMd: '감사!', isKo: true }).length >= 60);
  const rr = L.ensureMetaDescription({ title: 'Shared on LinkedIn — December 16, 2026', excerpt: L.excerptOf(L.REPOST_BODY.en), body: L.REPOST_BODY.en, isKo: false, date: '2026-12-16' });
  const rk = L.ensureMetaDescription({ title: 'LinkedIn 공유 — 2026년 12월 16일', excerpt: L.excerptOf(L.REPOST_BODY.ko), body: L.REPOST_BODY.ko, isKo: true, date: '2026-12-16' });
  eq('60자: 리포스트 표준 문장은 보강 없이 통과(EN·KO)', [rr.ok, rr.steps, rk.ok, rk.steps], [true, [], true, []]);
}
// 숫자 검사
{
  const m = L.numbersMatch;
  eq('숫자: 같음', m('Booth 60643, Jan 7–10, 2026', '60643번 부스, 1월 7–10일, 2026').ok, true);
  eq('숫자: September → 9월 허용', m('See you on September 3 at booth 12', '9월 3일 12번 부스에서 뵙겠습니다').ok, true);
  eq('숫자: 9월 → September 허용(한국어 원문)', m('9월 3일 12번 부스에서 뵙겠습니다', 'See you on September 3 at booth 12').ok, true);
  eq('숫자: 천 단위 쉼표·앞자리 0', m('1,000 visitors on 09:30', '1000명 09:30').ok, true);
  eq('숫자: 빠짐·더함', [m('Booth 60643 and 2026', 'booth 2026'), m('booth', '부스 7')].map((x) => [x.ok, x.missing, x.extra]), [[false, ['60643'], []], [false, [], ['7']]]);
  eq('숫자: 월 이름 없이 9 가 생기면 불일치', m('See you soon', '9월에 뵙겠습니다').ok, false);
}
// 제목 · slug
{
  eq('제목 정리', [L.cleanTitle('  "Day 1 at CES 2026."  '), L.cleanTitle('Hello\nWorld #CES'), L.cleanTitle(5)], ['Day 1 at CES 2026.', 'Hello World', '']);
  eq('제목: 꺾쇠·제어 문자 제거(JSON-LD script 탈출 방지)', [L.cleanTitle('</script><script>alert(1)</script>'), L.cleanTitle('A\u2028B<!--C')], ['/scriptscriptalert(1)/script', 'AB!--C']);
  const taken = new Set(['thank you, selectusa', 'thank you, selectusa — december 2026']);
  eq('제목 중복(대소문자 무시) → 구분어 → (2)', [L.uniqueTitle('New Title', taken, 'December 2026'), L.uniqueTitle('THANK YOU, SELECTUSA', taken, 'December 2026'), L.uniqueTitle('Thank You, SelectUSA', new Set(['thank you, selectusa']), 'December 2026')],
    ['New Title', 'THANK YOU, SELECTUSA — December 2026 (2)', 'Thank You, SelectUSA — December 2026']);
  eq('slug: 기본', [L.slugBase('Thank You, SelectUSA!'), L.slugBase('Day 1 at CES 2026: Booth #60643 Is Open Today'), L.slugBase('IFA'), L.slugBase('반암 소식'), L.slugBase("We're at Électronica & MRS")],
    ['thank-you-selectusa', 'day-1-at-ces-2026-booth', 'ifa-vanam-linkedin', 'vanam-linkedin-update', 'were-at-electronica-and-mrs']);
  eq('slug: 겹치면 -2, -3', [L.uniqueSlug('a-b-c', new Set()), L.uniqueSlug('a-b-c', new Set(['a-b-c'])), L.uniqueSlug('a-b-c', new Set(['a-b-c', 'a-b-c-2']))], ['a-b-c', 'a-b-c-2', 'a-b-c-3']);
  eq('slug 형식(3~6단어 + 번호)', ['thank-you-selectusa', 'a-b-c-d-e-f', 'a-b-c-d-e-f-2', 'a-b', 'A-b-c', 'a--b-c'].map((s) => L.SLUG_RE.test(s)), [true, true, true, false, false, false]);
}
// 금지 문자열(check-chat-guard·check-mail-guard 와 같은 기준)
{
  eq('금지: 평범한 글', contentGuardViolations('Visit booth 60643 at CES 2026 #VanaM https://vanam.co.kr'), []);
  eq('금지: 웹훅 주소·표식·비밀값 모양', [
    contentGuardViolations(`see https://${WEBHOOK_HOST}/v1/spaces/x`),
    contentGuardViolations(`mode ${CHAT_ON} ${CHAT_ON.replace('ON', 'OFF')}`),
    contentGuardViolations(['GOCSPX', 'abcdefghijkl'].join('-')),
    contentGuardViolations(['GOOGLE', 'CHAT', 'WEBHOOK'].join('_')),
  ], [['chat-webhook-host'], ['chat-mode-marker'], ['secret-shape'], ['chat-webhook-name']]);
}
// 상수 시간 비교 · 키 길이
{
  const k = 'a'.repeat(64);
  eq('키 비교', [L.timingSafeEqualStr(k, k), L.timingSafeEqualStr(k, k.slice(1)), L.timingSafeEqualStr(k, 'b' + k.slice(1)), L.timingSafeEqualStr('', ''), L.timingSafeEqualStr(k, undefined), L.timingSafeEqualStr('한글키', '한글키')], [true, false, false, true, false, true]);
  eq('키 최소 길이 32 · 정리', [L.MIN_INGEST_KEY_LEN, L.cleanSecret(' "abc"\n'), L.cleanSecret(5)], [32, 'abc', '']);
}
// 스키마(블로그 zod — content.config.ts 와 같은 모듈)
{
  const ts = Date.parse('2026-12-15T16:00:00Z');
  const obj = L.buildPostObject({ urn: 'urn:li:share:1', ts, title: 'T', title_ko: '티', body: 'b', body_ko: '비', excerpt: 'e', excerpt_ko: '이' });
  eq('JSON 키 순서(기존 글과 같음) · 임베드 높이 없음(모든 글 고정값)', Object.keys(obj), ['title', 'title_ko', 'url', 'category', 'body', 'body_ko', 'excerpt', 'excerpt_ko', 'date', 'published', 'order', 'linkedinUrl']);
  eq('JSON 값', [obj.url, obj.linkedinUrl, obj.date, obj.category, obj.published, obj.order], ['https://www.linkedin.com/feed/update/urn:li:share:1/', 'https://www.linkedin.com/feed/update/urn:li:share:1/', '2026-12-16', 'linkedin', true, 0]);
  eq('스키마 통과', blogSchema.safeParse(obj).success, true);
  eq('스키마 거부(제목 없음 · url 형식)', [blogSchema.safeParse({ ...obj, title: undefined }).success, blogSchema.safeParse({ ...obj, url: 'nope' }).success], [false, false]);
  eq('직렬화: 2칸 들여쓰기 · 끝 줄바꿈 없음(기존 파일과 같음)', [L.serializePost({ a: 1 }), readFileSync('src/content/blog/ces-2025-day-1.json', 'utf8').endsWith('}')], ['{\n  "a": 1\n}', true]);
  eq('기존 53편 모두 스키마 통과', readdirSync('src/content/blog').filter((f) => f.endsWith('.json')).every((f) => blogSchema.safeParse(JSON.parse(readFileSync(`src/content/blog/${f}`, 'utf8'))).success), true);
  eq('언어별 배치', [L.placeByLanguage({ srcLang: 'ko', source: '원문', translation: 'tr', titleEn: 'E', titleKo: 'K' }), L.placeByLanguage({ srcLang: 'en', source: 'src', translation: '번역', titleEn: 'E', titleKo: 'K' })],
    [{ body: 'tr', body_ko: '원문', title: 'E', title_ko: 'K' }, { body: 'src', body_ko: '번역', title: 'E', title_ko: 'K' }]);
}
// LinkedIn 대조
{
  const body = 'We are at #CES2026!\nVisit booth 60643 — see you there.';
  const page = (inner, title = 'VanaM Inc. on LinkedIn') => `<html><head><title>${title}</title><script>var x="VanaM Inc."</script></head><body>${inner}</body></html>`;
  const good = page('<a>VanaM Inc.</a><p>We are at <a href="#">hashtag<span>#</span>CES2026</a>!<br>Visit booth 60643 &mdash; see you there.</p>');
  const c = (res, b = body) => L.classifyEmbedCheck(res, b);
  eq('대조: 확인됨(태그·엔티티·hashtag 글자·줄바꿈 무시)', c({ status: 200, finalUrl: 'https://www.linkedin.com/embed/feed/update/urn:li:share:1', html: good }), { result: 'verified', reason: 'ok' });
  eq('대조: 불일치 3종', [c({ status: 404 }).reason, c({ status: 200, html: page('<a>Other Co.</a><p>We are at</p>', 'Other Co. on LinkedIn') }).reason, c({ status: 200, html: page('<a>VanaM Inc.</a><p>Totally different text here</p>') }).reason], ['http_404', 'not_vanam', 'body_differs']);
  eq('대조: 불일치는 mismatch', c({ status: 410 }).result, 'mismatch');
  eq('대조: 차단됨 — 999 · 로그인 이동 · 로그인 화면 · 시간 초과 · 429',
    [c({ status: 999 }), c({ status: 200, finalUrl: 'https://www.linkedin.com/authwall?trk=x', html: '' }), c({ status: 200, html: page('<form>Sign in</form>', 'LinkedIn Login, Sign in | LinkedIn') }), c({ error: 'timeout' }), c({ status: 429 })].map((x) => `${x.result}:${x.reason}`),
    ['blocked:http_999', 'blocked:login_redirect', 'blocked:login_page', 'blocked:timeout', 'blocked:http_429']);
  eq('대조: 빈 본문(리포스트)은 작성자만', c({ status: 200, html: good }, '').result, 'verified');
  // script 안의 "VanaM Inc." 만 있는 남의 글은 반암 글로 보지 않는다
  eq('대조: script 안의 이름은 무시', c({ status: 200, html: page('<p>Someone else</p>', 'Someone on LinkedIn') }).reason, 'not_vanam');
}
// AI 응답 읽기
{
  eq('AI 글자: Responses · chat · response', [
    L.extractAiText({ output: [{ type: 'reasoning', content: [{ text: 'thinking' }] }, { type: 'message', content: [{ type: 'output_text', text: '{"a":1}' }] }] }),
    L.extractAiText({ choices: [{ message: { content: 'x' } }] }), L.extractAiText({ response: 'y' }), L.extractAiText({ response: { a: 1 } }), L.extractAiText(null),
  ], ['{"a":1}', 'x', 'y', '{"a":1}', '']);
  eq('AI JSON: 코드펜스·앞뒤 설명·깨짐', [
    L.parseAiJson('```json\n{"title_en":"A","translation":"b"}\n```'), L.parseAiJson('Sure! Here it is: {"x": "y {z}"} hope that helps'),
    L.parseAiJson('{"x": '), L.parseAiJson('[1,2]'), L.parseAiJson(''),
  ], [{ title_en: 'A', translation: 'b' }, { x: 'y {z}' }, null, null, null]);
  eq('AI 한도 초과 판정(무료 일일 한도만)', [L.isAiQuotaError(new Error('4006: you have used up your daily free allocation of 10,000 neurons')), L.isAiQuotaError(new Error('InferenceUpstreamError')), L.isAiQuotaError(new Error('max tokens exceeded')), L.isAiQuotaError(new Error('input quota of context exceeded')), L.isAiQuotaError(null)], [true, false, false, false, false]);
  eq('AI 오류 코드만 꺼냄(문구 전체는 안 남김)', [L.aiErrorCode(new Error('5007: No such model @cf/x secret-ish text')), L.aiErrorCode(Object.assign(new Error('boom'), { name: 'InferenceUpstreamError' })), L.aiErrorCode('x')], ['5007', 'InferenceUpstreamError', 'Error']);
  const req = L.buildAiRequest({ source: '원문', srcLang: 'ko', examples: [{ title: 'Day 1 at CES 2025', title_ko: 'CES 2025 첫째 날' }] });
  ok('AI 요청: 방향·예시·JSON 지시', req.instructions.includes('Korean → English') && req.instructions.includes('CES 2025 첫째 날') && req.instructions.includes('"translation"') && req.input === '원문' && req.reasoning.effort === 'low');
  eq('모델 상수', L.AI_MODEL, '@cf/openai/gpt-oss-120b');
  ok('AI 요청: 출력 형식에 목표 언어(한→영 English · 영→한 Korean)', req.instructions.includes('"translation" MUST be written in English')
    && L.buildAiRequest({ source: 'x', srcLang: 'en', examples: [] }).instructions.includes('"translation" MUST be written in Korean'));
}

// 번역 언어 검사 — 2026-12-17 운영 시험에서 영어 원문이 번역 칸에 그대로 돌아왔는데 숫자 검사만으로 통과했다
{
  const C = L.checkTranslationLang, J = L.judgeTranslation;
  // 실제 사례 모양(영어 원문 · 번역 칸에 원문 그대로)
  const enSrc = 'VanaM is heading to SEMICON Taiwan 2026! Visit us at booth 12 from September 3 to learn about our thin-film solutions. #SEMICONTaiwan #VanaM';
  eq('언어: 영어 원문을 그대로 돌려줌 → 실패(same) · 사유 번역 안 됨 · 숫자 검사는 하지 않음', [C(enSrc, enSrc, 'en').reason, J(enSrc, enSrc, 'en').reasons], ['same', ['untranslated']]);
  eq('언어: 공백만 다른 원문도 같다고 본다', C(enSrc, '  ' + enSrc.replace(/ /g, '  ') + '\n', 'en').reason, 'same');
  eq('언어: 영어로 고쳐 쓴 글(원문과 다름) → 실패(language)', C(enSrc, enSrc.replace('heading to', 'going to'), 'en').reason, 'language');
  const koSrc = '반암이 9월 3일부터 SEMICON Taiwan 2026 부스 12에서 박막 솔루션을 선보입니다. 많은 관심 부탁드립니다! #SEMICONTaiwan';
  eq('언어: 한국어 원문을 그대로 돌려줌 → 실패(same)', C(koSrc, koSrc, 'ko').reason, 'same');
  eq('언어: 한→영인데 번역이 한국어 → 실패(language)', C(koSrc, '반암은 9월 3일부터 SEMICON Taiwan 2026 12번 부스에서 박막 제품을 보여 드립니다.', 'ko').reason, 'language');
  eq('언어: 정상 번역 양방향 통과', [J(enSrc, '반암이 SEMICON Taiwan 2026에 갑니다! 9월 3일부터 12번 부스에서 박막 솔루션을 만나 보세요. #SEMICONTaiwan #VanaM', 'en'), J(koSrc, 'VanaM will showcase thin-film solutions at SEMICON Taiwan 2026, booth 12, from September 3. We look forward to your interest! #SEMICONTaiwan', 'ko')].map((x) => [x.ok, x.reasons]), [[true, []], [true, []]]);
  eq('언어: 빈 번역 → 실패(empty)', [C(enSrc, '  \n', 'en').reason, J(enSrc, '', 'en').reasons], ['empty', ['untranslated']]);
  eq('언어: 숫자만 틀림 → 사유 숫자 / 둘 다 틀림 → 둘 다', [J(enSrc, '반암이 SEMICON Taiwan 2025에 갑니다! 9월 3일부터 12번 부스에서 박막 솔루션을 만나요. #SEMICONTaiwan', 'en').reasons, J(enSrc, 'VanaM goes to SEMICON Taiwan 2025 booth 12 on September 3 for thin films and much more.', 'en').reasons], [['numbers'], ['untranslated', 'numbers']]);
  // 해시태그·URL·이모지는 판정에서 뺀다
  eq('언어: 해시태그·URL·이모지 제거 후 글자 수', L.langStats('🚀 #VanaM #반암 https://vanam.co.kr/ko/ www.vanam.co.kr 👍🏻 안녕 Hi'), { ko: 2, en: 2, ratio: 0.5 });
  const tagHeavy = '🎉 #CES2026 #VanaM #ThinFilm #Semiconductor https://vanam.co.kr 🚀';
  eq('언어: 해시태그·URL 뿐인 짧은 글 → 원문 그대로여도 통과(판정할 글자 없음)', [C(tagHeavy, tagHeavy, 'en').ok, J(tagHeavy, tagHeavy, 'en').ok], [true, true]);
  const tagMostly = 'See you there! #CES2026 #VanaM #ThinFilm #Semiconductor #LasVegas https://vanam.co.kr/ko/news/';
  eq('언어: 해시태그·URL 이 대부분인 짧은 글 → 원문 그대로는 실패(same) · 번역은 통과(짧아서 비율 판정 안 함)', [C(tagMostly, tagMostly, 'en').reason, C(tagMostly, '그곳에서 뵙겠습니다! #CES2026 #VanaM #ThinFilm #Semiconductor #LasVegas https://vanam.co.kr/ko/news/', 'en').ok], ['same', true]);
  eq('언어: 짧은 글 원문 그대로 → 실패(영어·한국어)', [C('Proud moment! 🎉 #CES2026 #Vanam', 'Proud moment! 🎉 #CES2026 #Vanam', 'en').reason, C('자랑스러운 순간! #CES2026', '자랑스러운 순간! #CES2026', 'ko').reason], ['same', 'same']);
  eq('언어: 짧은 고유명사 글(20자 미만) → 고유명사만 남은 번역도 통과', C('VanaM @ CES 2026 🎉', 'CES 2026의 VanaM 🎉', 'en').ok, true);
  // 원문 언어: 해시태그·URL·이모지를 뺀 글로 판정 — 영어 해시태그가 많은 한국어 글
  const krTags = '반암이 박막 신제품을 공개했습니다. 감사합니다! #ThinFilm #Semiconductor #Materials #Innovation #DeepTech #Startup #Korea #Rochester #Photonics #Luminate #SPIE #CES2026';
  eq('원문 언어: 영어 해시태그가 많은 한국어 글 → ko (detectLang 원문 그대로는 en)', [L.srcLangOf(krTags), L.detectLang(krTags)], ['ko', 'en']);
  eq('원문 언어: 영어 글 · 한국어 글 · 글자 없음', [L.srcLangOf(enSrc), L.srcLangOf(koSrc), L.srcLangOf('🎉 #반암 #VanaM')], ['en', 'ko', 'en']);
  // 고유명사가 많은 글: 한국어 번역에 영문 이름이 많이 남아도 통과, 영어 번역에 한글 이름 하나는 통과
  const nounsEn = 'Thank you SPIE Photonics West, Moscone Center, AIM Photonics, Luminate NY and Rochester Institute of Technology for an amazing week in San Francisco!';
  const nounsKo = 'SPIE Photonics West, Moscone Center, AIM Photonics, Luminate NY, Rochester Institute of Technology 여러분, 샌프란시스코에서 멋진 한 주를 보내게 해 주셔서 감사드립니다!';
  eq('언어: 고유명사가 많은 영→한 번역 통과 · 원문 그대로는 실패', [C(nounsEn, nounsKo, 'en').ok, C(nounsEn, nounsEn, 'en').reason], [true, 'same']);
  eq('언어: 한→영 번역에 한글 이름(반암) 하나 남아도 통과', C('반암이 SPIE Photonics West 2026에서 박막 기술을 발표했습니다. 감사합니다!', 'VanaM (반암) presented its thin-film technology at SPIE Photonics West 2026. Thank you!', 'ko').ok, true);
  // 회귀: 기존 53편의 (body, body_ko) 쌍 — 영→한(body → body_ko) · 한→영(body_ko → body) 모두 통과
  const rows = readdirSync('src/content/blog').filter((f) => f.endsWith('.json')).map((f) => ({ slug: f.slice(0, -5), ...JSON.parse(readFileSync(`src/content/blog/${f}`, 'utf8')) }));
  const badEnKo = rows.filter((r) => !C(r.body, r.body_ko, 'en').ok).map((r) => r.slug);
  const badKoEn = rows.filter((r) => !C(r.body_ko, r.body, 'ko').ok).map((r) => r.slug);
  eq(`언어 회귀: 기존 ${rows.length}편 영→한(body → body_ko) 전부 통과`, badEnKo, []);
  eq(`언어 회귀: 기존 ${rows.length}편 한→영(body_ko → body) 전부 통과`, badKoEn, []);
  eq('언어 회귀: 53편 모두 판정 대상(글자 20자 이상 — 건너뛴 글 없음)', rows.filter((r) => L.langStats(r.body).ko + L.langStats(r.body).en < L.LANG_MIN_LETTERS || L.langStats(r.body_ko).ko + L.langStats(r.body_ko).en < L.LANG_MIN_LETTERS).map((r) => r.slug), []);
  // 재생성 안내 · 알림 사유
  eq('재생성 안내: 사유별 문구', [
    L.retryNoteFor(['numbers'], 'ko'),
    L.retryNoteFor(['untranslated'], 'ko').includes('MUST translate the post into Korean') && !L.retryNoteFor(['untranslated'], 'ko').includes('number'),
    L.retryNoteFor(['untranslated'], 'en').includes('into English'),
    L.retryNoteFor(['untranslated', 'numbers'], 'ko').includes('Korean') && L.retryNoteFor(['untranslated', 'numbers'], 'ko').includes('Copy every number exactly'),
    L.retryNoteFor(['titles'], 'ko'),
    L.retryNoteFor(['broken'], 'ko'),
  ], ['Your previous translation changed or dropped some numbers. Copy every number exactly.', true, true, true, 'Your previous answer was missing "title_en" or "title_ko". Return all three fields.',
    'Your previous answer was not a valid JSON object. Answer with ONLY the JSON object described above.']);
  eq('알림 사유: 숫자 불일치 / 번역 안 됨 / 둘 다', [L.reviewReasonText(['numbers'], 'ko'), L.reviewReasonText(['untranslated'], 'ko'), L.reviewReasonText(['untranslated'], 'en'), L.reviewReasonText(['untranslated', 'numbers'], 'ko')],
    ['숫자 불일치(원문과 번역의 숫자가 다름)', '번역 안 됨(한국어로 번역되지 않음)', '번역 안 됨(영어로 번역되지 않음)', '번역 안 됨(한국어로 번역되지 않음) · 숫자 불일치(원문과 번역의 숫자가 다름)']);
  eq('알림 사유: 재생성 깨짐·호출 실패 · 제목 빠짐은 넣지 않음', [L.reviewReasonText(['numbers', 'broken'], 'ko'), L.reviewReasonText(['untranslated', 'retry_error'], 'ko'), L.reviewReasonText(['numbers', 'titles'], 'ko')],
    ['숫자 불일치(원문과 번역의 숫자가 다름) · 재생성 응답 깨짐', '번역 안 됨(한국어로 번역되지 않음) · 재생성 호출 실패', '숫자 불일치(원문과 번역의 숫자가 다름)']);
}

// AI 출력 문자 정리 — 원문에 없는 U+2010·U+2011 → "-", U+00A0·U+202F·U+2007 → 공백. 원문에 있으면 그대로.
{
  const S = L.sanitizeAiText;
  const src = '박막 연구와 생산을 잇는 반암의 고부가가치 솔루션';
  eq('문자 정리: 제목·번역의 U+2011 → 하이픈', [S('Thin\u2011Film Solutions', src), S('research\u2011manufacturing and higher\u2011value', src)], ['Thin-Film Solutions', 'research-manufacturing and higher-value']);
  eq('문자 정리: U+2010 → 하이픈 · U+00A0·U+202F·U+2007 → 공백', S('a\u2010b c\u00a0d e\u202ff g\u2007h', src), 'a-b c d e f g h');
  eq('문자 정리: 원문에 U+2011 이 있으면 유지(다른 문자는 정리)', S('Thin\u2011Film\u00a0X', 'Our Thin\u2011Film line'), 'Thin\u2011Film X');
  eq('문자 정리: em dash·en dash·둥근 따옴표·이모지·일반 하이픈은 그대로', S('A — B – C “D” ‘E’ 🚀 x-y', src), 'A — B – C “D” ‘E’ 🚀 x-y');
  eq('문자 정리: 글자가 아닌 값은 그대로(제목 없음 처리는 cleanTitle)', [S(undefined, src), S(null, src), L.cleanTitle(S(undefined, src))], [undefined, null, '']);
  eq('문자 정리 후 slug: 일반 하이픈과 같은 결과', L.slugBase(L.cleanTitle(S('Thin\u2011Film Partnership With KIST', src))), 'thin-film-partnership-with-kist');
}

// 번역 메모리 — 새 글과 가장 비슷한 기존 글의 원문·번역 쌍(lib/linkedin-tm.js)
{
  const sel = (o) => TM.selectTmExamples(TM_ROWS, o);
  eq('번역 메모리 토큰: 해시태그 · 3글자 이상 단어 · 숫자 2자리 이상 · 한글 두 글자 묶음 · URL 제외', TM.tmTokens('Thin-film at CES 2026 #ThinFilms 박막이 https://vanam.co.kr/x a 7'), ['#thinfilms', '2026', 'ces', 'film', 'thin', '막이', '박막']);
  eq('번역 메모리 대상: 둘 다 있고 서로 다름 · 리포스트 표준 문장 제외', [TM.isTmEligible({ body: 'a', body_ko: '가' }), TM.isTmEligible({ body: 'a b', body_ko: ' a  b ' }), TM.isTmEligible({ body: 'a', body_ko: '' }), TM.isTmEligible({ body: L.REPOST_BODY.en, body_ko: L.REPOST_BODY.ko }), TM.isTmEligible({ body: 'x', body_ko: L.REPOST_BODY.ko })], [true, false, false, false, false]);
  eq('번역 메모리 대상: 용어가 어긋난 쌍(얇은 필름 · 박막→film)은 넣지 않는다 — 자동 게시 글이 틀린 용어를 가르치지 않게', [TM.isTmEligible({ body: 'We make thin films.', body_ko: '저희는 얇은 필름을 만듭니다.' }), TM.isTmEligible({ body: 'We make films.', body_ko: '저희는 박막을 만듭니다.' }), TM.isTmEligible({ body: 'We make thin films.', body_ko: '저희는 박막을 만듭니다.' })], [false, false, true]);
  ok('번역 메모리: 빌드 하한(10편) 아래로 떨어지지 않는다', TM_ROWS.length >= TM.TM_MIN_ROWS && TM.TM_MIN_ROWS === 10);
  eq('번역 메모리: 행 목록이 없어도 오류 없이 빈 결과', TM.selectTmExamples(null, { source: REAL_SRC, srcLang: 'en' }), { examples: [], chars: 0, fallback: false });
  eq('번역 메모리 행: 기존 53편 모두(같은 글·리포스트 표준 문장 없음) · 최근 글 먼저', [TM_ROWS.length, TM_ROWS.every((r, i) => !i || TM_ROWS[i - 1].date >= r.date)], [BLOG_FILES.length, true]);
  // 같은 입력 → 같은 예시(행 순서를 뒤섞어도)
  const a = sel({ source: REAL_SRC, srcLang: 'en' });
  const b = TM.selectTmExamples([...TM_ROWS].reverse(), { source: REAL_SRC, srcLang: 'en' });
  eq('번역 메모리: 같은 입력이면 같은 예시(두 번 · 행 순서 뒤섞음)', [sel({ source: REAL_SRC, srcLang: 'en' }).examples.map((e) => e.slug), b.examples.map((e) => e.slug)], [a.examples.map((e) => e.slug), a.examples.map((e) => e.slug)]);
  eq('번역 메모리: 기본 k = 3 · 상한 6,000자', [a.examples.length, TM.TM_K, TM.TM_MAX_CHARS, a.chars <= TM.TM_MAX_CHARS], [3, 3, 6000, true]);
  // 실제 사례: 고른 예시 안에 thin film ↔ 박막 쌍이 있다
  const TF = /\bthin(?:\s+|-)films?\b/i;
  ok('번역 메모리 실제 사례: 예시에 thin film ↔ 박막 쌍이 들어 있다(새 웹사이트 글)', a.examples.some((e) => TF.test(e.source) && e.translation.includes('박막')), JSON.stringify(a.examples.map((e) => e.slug)));
  ok('번역 메모리 실제 사례: 겹침이 있어 최근 글 대체가 아니다', !a.fallback);
  // 길이 상한 — 넘치는 글은 건너뛰고 다음 후보
  const small = sel({ source: REAL_SRC, srcLang: 'en', maxChars: 1500 });
  ok('번역 메모리: 상한을 줄이면 합계가 상한 안(긴 글은 건너뜀)', small.chars <= 1500 && small.examples.every((e) => e.source.length + e.translation.length <= 1500) && small.examples.length >= 1, `${small.chars}`);
  eq('번역 메모리: 고를 글이 없으면 예시 없음 · 최근 글 대체 표시도 아님', [TM.selectTmExamples([], { source: REAL_SRC, srcLang: 'en' }).examples, TM.selectTmExamples([], { source: REAL_SRC, srcLang: 'en' }).fallback], [[], false]);
  eq('번역 메모리: 상한보다 긴 글뿐이면 예시 없음', sel({ source: REAL_SRC, srcLang: 'en', maxChars: 10 }).examples, []);
  // 겹침 0 → 가장 최근 글 k편
  const none = sel({ source: '🎉🎉 Zzqxv!', srcLang: 'en' });
  eq('번역 메모리: 겹침이 없으면 최근 글 3편', [none.fallback, none.examples.map((e) => e.slug)], [true, TM_ROWS.slice(0, 3).map((r) => r.slug)]);
  // 자기 자신 제외 — 번호 · slug
  const me = TM_ROWS.find((r) => r.ids.length);
  const withMe = sel({ source: me.en, srcLang: 'en' });
  ok('번역 메모리: 기존 글 원문을 넣으면 그 글이 1순위(점수 확인)', withMe.examples[0]?.slug === me.slug, withMe.examples[0]?.slug);
  eq('번역 메모리: 같은 번호 · 같은 slug 는 뺀다', [sel({ source: me.en, srcLang: 'en', excludeIds: me.ids }).examples.some((e) => e.slug === me.slug), sel({ source: me.en, srcLang: 'en', excludeSlugs: [me.slug] }).examples.some((e) => e.slug === me.slug)], [false, false]);
  // 방향: 한국어 원문이면 한국어 본문끼리 비교하고 KO → EN 쌍을 돌려준다
  const koSel = sel({ source: me.ko, srcLang: 'ko' });
  eq('번역 메모리: 한국어 원문 → KO 원문 · EN 번역 쌍', [koSel.examples[0]?.slug, koSel.examples[0]?.source, koSel.examples[0]?.translation], [me.slug, me.ko, me.en]);
  // 53편 회귀: 각 글을 새 글로 보고(자기 제외) 양방향 — 항상 3편 · 상한 안 · 자기 없음 · 최근 글 대체 없음
  const bad = [];
  for (const lang of ['en', 'ko']) for (const r of TM_ROWS) {
    const x = sel({ source: lang === 'en' ? r.en : r.ko, srcLang: lang, excludeIds: r.ids, excludeSlugs: [r.slug] });
    if (x.examples.length !== TM.TM_K || x.chars > TM.TM_MAX_CHARS || x.examples.some((e) => e.slug === r.slug) || x.fallback) bad.push(`${lang}:${r.slug}`);
  }
  eq(`번역 메모리 회귀: 기존 ${TM_ROWS.length}편 × 양방향 — 3편 · 6,000자 안 · 자기 제외 · 겹침 있음`, bad, []);
}

// 지시문 — 번역 메모리 예시가 번역 방향에 맞게 들어간다 · 문체 표본과 겹치지 않는다
{
  const ex = [{ title: 'Day 1 at CES 2025', title_ko: 'CES 2025 첫째 날' }];
  const mem = [{ source: 'We make thin films.', translation: '저희는 박막을 만듭니다.' }, { source: 'Visit booth 12.', translation: '12번 부스를 방문해 주세요.' }];
  const en = L.buildAiRequest({ source: 'x', srcLang: 'en', examples: ex, memory: mem }).instructions;
  const i1 = en.indexOf('[Example 1 — English original]'), i2 = en.indexOf('We make thin films.'), i3 = en.indexOf('[Example 1 — Korean translation]'), i4 = en.indexOf('저희는 박막을 만듭니다.'), i5 = en.indexOf('[Example 2 — English original]');
  ok('지시문(영→한): EN 원문 → KO 번역 순서로 예시 2쌍', i1 >= 0 && i1 < i2 && i2 < i3 && i3 < i4 && i4 < i5 && en.includes('[End of reference translations]'), en);
  ok('지시문(영→한): 용어·말투는 예시를 따르라', en.includes('Follow their terminology') && en.includes('tone'));
  ok('지시문(영→한): 예시가 있으면 문체 표본(SelectUSA) 없음 · 제목 예시·합니다체 규칙은 그대로', !en.includes('Open Tech 1 Session') && en.includes('- EN: Day 1 at CES 2025 | KO: CES 2025 첫째 날') && en.includes('합니다체'));
  const koMem = mem.map((m) => ({ source: m.translation, translation: m.source }));
  const ko = L.buildAiRequest({ source: 'x', srcLang: 'ko', examples: ex, memory: koMem }).instructions;
  const k1 = ko.indexOf('[Example 1 — Korean original]'), k2 = ko.indexOf('저희는 박막을 만듭니다.'), k3 = ko.indexOf('[Example 1 — English translation]'), k4 = ko.indexOf('We make thin films.');
  ok('지시문(한→영): KO 원문 → EN 번역 순서', k1 >= 0 && k1 < k2 && k2 < k3 && k3 < k4 && !ko.includes('English original'), ko);
  const plain = L.buildAiRequest({ source: 'x', srcLang: 'en', examples: ex }).instructions;
  ok('지시문: 예시가 없으면 예전처럼 문체 표본을 넣는다', plain.includes('Open Tech 1 Session') && !plain.includes('Reference translations'));
  eq('지시문: 요청 형식(Responses) · 추출 옵션은 넣지 않음(문서 미확인)', Object.keys(L.buildAiRequest({ source: 'x', srcLang: 'en', examples: ex, memory: mem })), ['instructions', 'input', 'reasoning']);
  eq('추출 옵션(messages 대체 경로): temperature 0.2 · seed · max_tokens 8192', L.AI_CHAT_OPTIONS, { temperature: 0.2, seed: 20261217, max_tokens: 8192 });
}

// 핵심 용어 검사(안전망) — thin film ↔ 박막
{
  const T = L.termsOk, J = L.judgeTranslation;
  eq('용어 실제 사례: "✨ 얇은 필름이 이제 …" → 실패(사유: 용어)', [T(REAL_SRC, realKo('얇은 필름'), 'en'), J(REAL_SRC, realKo('얇은 필름'), 'en').reasons], [false, ['terms']]);
  eq('용어 실제 사례: "✨ 박막이 이제 …" → 통과', [T(REAL_SRC, realKo('박막'), 'en'), J(REAL_SRC, realKo('박막'), 'en')], [true, { ok: true, reasons: [], target: 'ko' }]);
  const s = 'We grow thin films for optics.';
  eq('용어(영→한): 박막 통과 · 얇은 막 실패 · 박막과 얇은 필름이 섞이면 실패 · 박막 없음 실패', [T(s, '광학용 박막을 성장시킵니다.', 'en'), T(s, '광학용 얇은 막을 성장시킵니다.', 'en'), T(s, '광학용 박막과 얇은필름을 성장시킵니다.', 'en'), T(s, '광학용 필름을 성장시킵니다.', 'en')], [true, false, false, false]);
  eq('용어(영→한): 얇은 막대(다른 말)는 얇은 막으로 보지 않는다', T('Thin films on a thin rod.', '얇은 막대 위의 박막입니다.', 'en'), true);
  eq('용어(영→한): thin-film · Thin Films 도 대상', [T('Our thin-film line', '저희의 필름 제품군', 'en'), T('Specialty Thin Films', '특수 박막', 'en')], [false, true]);
  eq('용어(영→한): 고유명사로 영어 그대로 남은 Thin Film 은 통과(기존 ces-2025-day-1)', T('Showcasing VanaM Thin Film Semiconductors technology.', 'VanaM Thin Film Semiconductors의 기술을 선보입니다.', 'en'), true);
  eq('용어: 해시태그·URL 안의 표기는 판정에서 뺀다', [T('Great week! #ThinFilms https://x.com/thin-film', '멋진 한 주였습니다! #ThinFilms https://x.com/thin-film', 'en'), T('좋은 한 주였습니다! #박막', 'Great week! #박막', 'ko')], [true, true]);
  eq('용어(한→영): 박막 → thin film 계열 필요', [T('반암의 박막 기술', "VanaM's thin-film technology", 'ko'), T('반암의 박막 기술', "VanaM's film technology", 'ko'), T('반암의 박막 기술', "VanaM's thin films", 'ko')], [true, false, true]);
  eq('용어: 번역이 안 됐으면 사유는 번역 안 됨 하나(용어 검사 안 함)', J(REAL_SRC, REAL_SRC, 'en').reasons, ['untranslated']);
  eq('용어만 어긋남 판정', [L.onlyTermsFailed({ reasons: ['terms'] }), L.onlyTermsFailed({ reasons: ['terms', 'numbers'] }), L.onlyTermsFailed({ reasons: [] })], [true, false, false]);
  // 회귀: 기존 53편 (body, body_ko) 양방향 — 용어 검사 · 전체 판정(숫자·언어·용어) 모두 통과
  const rows = BLOG_FILES.map((f) => ({ slug: f.slug, ...f.data }));
  eq(`용어 회귀: 기존 ${rows.length}편 영→한 · 한→영 용어 통과`, [rows.filter((r) => !T(r.body, r.body_ko, 'en')).map((r) => r.slug), rows.filter((r) => !T(r.body_ko, r.body, 'ko')).map((r) => r.slug)], [[], []]);
  // 전체 판정에서도 용어·언어 사유는 하나도 없다(숫자 검사는 이번 변경 전과 같다 — 사람 번역이 "Day 1"→"첫째 날"처럼 옮긴 5편은 숫자 사유가 난다)
  const lt = (r, a, b, lang) => J(r[a], r[b], lang).reasons.filter((x) => x !== 'numbers');
  eq(`판정 회귀: 기존 ${rows.length}편 영→한 · 한→영 전체 판정에 용어·언어 사유 없음`, [rows.filter((r) => lt(r, 'body', 'body_ko', 'en').length).map((r) => r.slug), rows.filter((r) => lt(r, 'body_ko', 'body', 'ko').length).map((r) => r.slug)], [[], []]);
  eq('재생성 안내(용어): 방향별 문구', [L.retryNoteFor(['terms'], 'ko').includes('"박막"') && L.retryNoteFor(['terms'], 'ko').includes('얇은 필름'), L.retryNoteFor(['terms'], 'en').includes('"thin film"'), L.retryNoteFor(['numbers', 'terms'], 'ko').includes('Copy every number exactly')], [true, true, true]);
  eq('알림 사유(용어)', [L.reviewReasonText(['terms'], 'ko'), L.reviewReasonText(['terms', 'retry_error'], 'ko')], ['용어 확인 필요(thin film ↔ 박막)', '용어 확인 필요(thin film ↔ 박막) · 재생성 호출 실패']);
}

// ══ ② 수신 API 묶어서 돌리기 ═══════════════════════════════════════════════════
const blogRows = readdirSync('src/content/blog').filter((f) => f.endsWith('.json')).sort().map((f) => {
  const d = JSON.parse(readFileSync(`src/content/blog/${f}`, 'utf8'));
  return { slug: f.slice(0, -5), title: d.title ?? '', title_ko: d.title_ko ?? '', url: d.url ?? '', linkedinUrl: d.linkedinUrl ?? '' };
});
const STUBS = [
  [/^cloudflare:workers$/, `export const env = new Proxy({}, { get: (_, k) => globalThis.__li.env[k] });`],
  [/^virtual:vanam-blog-index$/, `export default ${JSON.stringify(blogRows)};`],
  // 번역 메모리 — astro.config.mjs 와 같은 함수(buildTmRows)로 실제 53편에서 만든다
  [/^virtual:vanam-translation-memory$/, `export default ${JSON.stringify(TM_ROWS)};`],
  [/\/lib\/db$/, `export async function db() { return globalThis.__li.db; }`],
  [/\/lib\/rate-limit$/, `export async function rateLimit(db, bucket) { globalThis.__li.buckets.push(bucket); return globalThis.__li.rl; }
    export async function rateRefund(db, bucket) { globalThis.__li.refunds.push(bucket); }
    export function tooMany(s) { return new Response(JSON.stringify({ ok: false, error: 'rate_limited' }), { status: 429 }); }`],
  [/\/lib\/chat-send$/, `export async function sendChat(text, opts) { globalThis.__li.chats.push({ text, ...opts }); return globalThis.__li.chatResult; }`],
];
const dir = mkdtempSync(join(tmpdir(), 'li-ingest-'));
let API;
try {
  const out = join(dir, 'm.mjs');
  await build({
    stdin: { contents: `export { POST, ALL } from ${JSON.stringify(resolve('src/pages/api/linkedin/ingest.ts'))};`, resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
    plugins: [{
      name: 'stubs',
      setup(b) {
        b.onResolve({ filter: /.*/ }, (a) => {
          const hit = STUBS.findIndex(([re]) => re.test(a.path));
          return hit >= 0 ? { path: String(hit), namespace: 'stub' } : undefined;
        });
        b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: STUBS[Number(a.path)][1], loader: 'js' }));
      },
    }],
  });
  API = await import(pathToFileURL(out).href);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// 가짜 D1 — linkedin_posts 한 표(이 API 가 쓰는 문장 4종만)
function fakeD1(initial = []) {
  const rows = new Map(initial.map((r) => [r.urn, { slug: null, title: null, title_ko: null, attempts: 0, last_error: null, commit_sha: null, ...r }]));
  const log = [];
  const exec = (sql, a, mode) => {
    log.push(sql.trim().split(/\s+/).slice(0, 2).join(' '));
    if (/^SELECT urn, ts_ms/.test(sql.trim())) return { results: [...rows.values()].map((r) => ({ ...r })) };
    if (sql.includes("'processing'")) { // 처리 중 표시
      const [urn, ts, now, stale] = a; const r = rows.get(urn);
      if (!r) { rows.set(urn, { urn, ts_ms: ts, status: 'pending', slug: null, title: null, title_ko: null, attempts: 0, last_error: 'processing', updated_at: now }); return { urn }; }
      if (r.status === 'pending' && (r.last_error == null || !['processing', 'committing'].includes(r.last_error) || r.updated_at < stale)) { r.last_error = 'processing'; r.updated_at = now; return { urn }; }
      return null;
    }
    if (/^UPDATE linkedin_posts SET slug/.test(sql.trim())) { // 커밋 직전 표시
      if (globalThis.__li.failMark) throw new Error('D1 down');
      const [urn, slug, title, title_ko, now] = a; const r = rows.get(urn);
      if (r) Object.assign(r, { slug, title, title_ko, last_error: 'committing', updated_at: now });
      return null;
    }
    if (sql.includes('RETURNING attempts, status')) { // 실패 기록
      const [urn, ts, status, inc, err, now, max] = a; const r = rows.get(urn);
      if (!r) { const n = { urn, ts_ms: ts, status, attempts: inc, last_error: err, updated_at: now }; rows.set(urn, n); return { attempts: n.attempts, status: n.status }; }
      r.attempts += inc; r.status = status === 'failed' || r.attempts >= max ? 'failed' : 'pending'; r.last_error = err; r.updated_at = now;
      return { attempts: r.attempts, status: r.status };
    }
    if (sql.includes("'published'")) { // 게시 기록
      if (globalThis.__li.failPublish > 0) { globalThis.__li.failPublish--; throw new Error('D1 down'); }
      const [urn, ts, slug, title, title_ko, sha, now] = a; const r = rows.get(urn) ?? { urn, ts_ms: ts, attempts: 0 };
      Object.assign(r, { status: 'published', slug, title, title_ko, commit_sha: sha ?? r.commit_sha ?? null, last_error: null, updated_at: now }); rows.set(urn, r);
      return null;
    }
    throw new Error('unexpected SQL ' + sql.slice(0, 40));
  };
  const stmt = (sql, a = []) => ({ bind: (...b) => stmt(sql, b), all: async () => exec(sql, a, 'all'), first: async () => exec(sql, a, 'first'), run: async () => { exec(sql, a, 'run'); return {}; } });
  return { prepare: (sql) => stmt(sql), rows, log };
}

const KEY = 'k'.repeat(40);
const idAt = (iso, low = 1n) => String((BigInt(Date.parse(iso)) << 22n) | low);
const post = (iso, text, extra = {}) => ({ id: `urn:li:share:${idAt(iso)}`, author: L.ORG_URN, commentary: text, visibility: 'PUBLIC', lifecycleState: 'PUBLISHED', ...extra });
const embedHtml = (text) => `<html><head><title>VanaM Inc. on LinkedIn</title></head><body><a>VanaM Inc.</a><p>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')}</p></body></html>`;

/**
 * 한 번 돌린다. o.embed(urn) → { status, html } | 'throw' · o.ai(callIndex, input) → 응답 | Error · o.gh(method, path, body, n) → 응답 덮기
 */
async function run({ body, key = KEY, method = 'POST', dry = false, env = {}, d = fakeD1(), embed, ai, gh = () => null, rl = { ok: true, remaining: 1, retryAfterSec: 0 }, headerKey = KEY, rawBody, chatResult = { sent: true, reason: 'ok' }, failPublish = 0, failMark = false } = {}) {
  const state = { env: { LINKEDIN_INGEST_KEY: key, GITHUB_BLOG_TOKEN: 'ghtoken', ...env }, db: d, chats: [], buckets: [], refunds: [], rl, aiCalls: [], ghCalls: [], embedCalls: [], chatResult, failPublish, failMark };
  if (state.env.AI === undefined) state.env.AI = { run: async (model, input) => { state.aiCalls.push({ model, input }); const r = ai ? ai(state.aiCalls.length - 1, input) : null; if (r instanceof Error) throw r; return r; } };
  globalThis.__li = state;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://www.linkedin.com/embed/')) {
      state.embedCalls.push(u);
      const e = embed ? embed(u) : { status: 200, html: '' };
      if (e === 'throw') { const err = new Error('t'); err.name = 'TimeoutError'; throw err; }
      // Response 는 200~599 만 받는다 — LinkedIn 의 999 는 비슷한 모양의 객체로 흉내 낸다
      if (e.status < 200 || e.status > 599) return { status: e.status, ok: false, url: u, body: null, text: async () => '' };
      const res = new Response(e.html ?? '', { status: e.status });
      Object.defineProperty(res, 'url', { value: e.finalUrl ?? u });
      return res;
    }
    if (u.startsWith('https://api.github.com/')) {
      const m = (init.method ?? 'GET').toUpperCase(); const path = u.replace('https://api.github.com/repos/LeeJunHeon/vanam-website', '');
      const b = init.body ? JSON.parse(init.body) : undefined;
      state.ghCalls.push({ m, path, b, auth: init.headers?.Authorization, ua: init.headers?.['User-Agent'] });
      const o = gh(m, path, b, state.ghCalls.filter((c) => c.m === m && c.path === path).length);
      if (o === 'throw') { const err = new Error('t'); err.name = 'TimeoutError'; throw err; }
      if (o) return new Response(JSON.stringify(o.body ?? {}), { status: o.status });
      if (m === 'GET' && path.startsWith('/contents/')) return new Response('{}', { status: 404 });
      if (m === 'POST' && path === '/git/blobs') return new Response(JSON.stringify({ sha: `blob${state.ghCalls.length}` }), { status: 201 });
      if (m === 'GET' && path === '/git/ref/heads/main') return new Response(JSON.stringify({ object: { sha: 'head1' } }), { status: 200 });
      if (m === 'GET' && path.startsWith('/git/commits/')) return new Response(JSON.stringify({ tree: { sha: 'tree0' } }), { status: 200 });
      if (m === 'POST' && path === '/git/trees') return new Response(JSON.stringify({ sha: 'tree1' }), { status: 201 });
      if (m === 'POST' && path === '/git/commits') return new Response(JSON.stringify({ sha: 'commit1' }), { status: 201 });
      if (m === 'PATCH' && path === '/git/refs/heads/main') return new Response(JSON.stringify({ object: { sha: b.sha } }), { status: 200 });
      return new Response('{}', { status: 500 });
    }
    throw new Error('unexpected fetch ' + u);
  };
  const headers = { 'Content-Type': 'application/json', ...(headerKey != null ? { 'X-Ingest-Key': headerKey } : {}) };
  const req = new Request(`https://vanam.co.kr/api/linkedin/ingest${dry ? '?dry=1' : ''}`, { method, headers, body: method === 'POST' ? (rawBody ?? JSON.stringify(body ?? { posts: [] })) : undefined });
  const res = method === 'POST' ? await API.POST({ request: req }) : await API.ALL({ request: req });
  let out = null; try { out = await res.json(); } catch { /* 빈 응답 */ }
  return { status: res.status, out, state, d };
}
const aiGood = (title_en, title_ko, translation) => () => ({ output: [{ type: 'message', content: [{ type: 'output_text', text: '```json\n' + JSON.stringify({ title_en, title_ko, translation }) + '\n```' }] }] });

// 인증·형식
{
  eq('키 미설정 → 503', (await run({ key: '' })).status, 503);
  eq('키 31자 → 503(약한 키 거부)', (await run({ key: 'x'.repeat(31), headerKey: 'x'.repeat(31) })).status, 503);
  const r = await run({ key: 'x'.repeat(32), headerKey: 'x'.repeat(32) });
  eq('키 32자 → 동작(200)', r.status, 200);
  eq('횟수 제한 버킷 이름 · 맞는 키는 되돌림', [r.state.buckets, r.state.refunds], [['linkedinIngest'], ['linkedinIngest']]);
  eq('틀린 키는 되돌리지 않음', (await run({ headerKey: 'x'.repeat(40) })).state.refunds, []);
  eq('키 다름 → 401 · 헤더 없음 → 401', [(await run({ headerKey: KEY.slice(1) + 'x' })).status, (await run({ headerKey: null })).status], [401, 401]);
  eq('POST 아님 → 405', (await run({ method: 'GET' })).status, 405);
  eq('횟수 초과 → 429(인증 전)', (await run({ rl: { ok: false, retryAfterSec: 9 }, headerKey: 'wrong' })).status, 429);
  eq('JSON 아님 → 400 · 모양 다름 → 400 · 200,000자 넘음 → 413', [(await run({ rawBody: '{nope' })).status, (await run({ body: { data: 1 } })).status, (await run({ rawBody: JSON.stringify({ posts: [], pad: 'x'.repeat(200_001) }) })).status], [400, 400, 413]);
  eq('시험 모드가 아니고 D1 없음 → 503', (await run({ d: null })).status, 503);
}

// 시험 모드 — 영어 원문 1건 + 제외·중복·기준 시각
{
  const text = 'Day 1 at {hashtag|\\#|CES2026} is a wrap! Thank you @[SelectUSA](urn:li:organization:1) for stopping by booth 60643.\n\nSee you tomorrow at 10:00.';
  const plain = L.littleTextToPlain(text);
  const ko = '#CES2026 1일차를 마쳤습니다! 60643번 부스에 들러주신 SelectUSA께 감사드립니다.\n\n내일 10:00에 뵙겠습니다.';
  const body = { posts: [
    post('2026-12-14T01:00:00Z', text),
    { 'Post ID': 'urn:li:activity:7460128869891608576', 'Author ID': L.ORG_URN, 'Post Text': 'old', Visibility: 'PUBLIC', 'Lifecycle State': 'PUBLISHED' }, // 기존 마지막 글(기준 시각 전)
    post('2026-05-13T00:48:46.500Z', 'near', { id: `urn:li:share:${idAt('2026-05-13T00:48:46.500Z')}` }), // 기존 글과 1.4초 차 → 중복(기준 시각 이후)
    post('2026-04-01T00:00:00Z', 'before cutoff'),
    post('2026-12-14T02:00:00Z', 'other', { author: 'urn:li:organization:999' }),
    post('2026-12-14T03:00:00Z', 'private', { visibility: 'CONNECTIONS' }),
    { id: 'urn:li:comment:1' },
    'garbage',
  ] };
  const r = await run({ body, dry: true, embed: () => ({ status: 200, html: embedHtml(plain) }), ai: aiGood('Day 1 at CES 2026', 'CES 2026 첫째 날', ko) });
  eq('시험: 200 · dry', [r.status, r.out.dry], [200, true]);
  eq('시험: 집계(받음 8 · 대상 4 · 기존 글 ±3초 1 · 기준 시각 전 2)', [r.out.received, r.out.eligible, r.out.skippedExisting, r.out.beforeCutoff], [8, 4, 1, 2]);
  eq('시험: 제외 사유', r.out.excluded.map((e) => e.reason), ['other_author', 'not_public', 'bad_id', 'not_object']);
  eq('시험: 처리 결과', r.out.processed.map((p) => [p.status, p.slug, p.title, p.title_ko]), [['dry_run', 'day-1-at-ces-2026', 'Day 1 at CES 2026', 'CES 2026 첫째 날']]);
  const j = r.out.drafts?.[0]?.json ?? {};
  eq('시험: JSON 경로·대조', [r.out.drafts?.[0]?.path, r.out.drafts?.[0]?.check], ['src/content/blog/day-1-at-ces-2026.json', 'verified']);
  eq('시험: JSON 본문(EN 원문 · KO 번역)', [j.body, j.body_ko, j.excerpt, j.excerpt_ko, j.date], [plain, ko, plain.split('\n')[0], ko.split('\n')[0], '2026-12-14']);
  eq('시험: 스키마 통과 · 높이 필드 없음', [blogSchema.safeParse(j).success, j.embedHeight, j.embedHeightMobile], [true, undefined, undefined]);
  eq('시험: 커밋·D1 쓰기·알림 없음', [r.state.ghCalls.filter((c) => c.m !== 'GET').length, r.d.log.filter((s) => s !== 'SELECT urn,').length, r.state.chats.length], [0, 0, 0]);
  eq('시험: GitHub 경로 확인은 한다(GET contents · 토큰 · User-Agent)', r.state.ghCalls.map((c) => [c.m, c.path, c.auth, c.ua]), [['GET', '/contents/src/content/blog/day-1-at-ces-2026.json?ref=main', 'Bearer ghtoken', 'vanam-blog-ingest']]);
  eq('시험: AI 1회 · 모델 · Responses 형식', [r.state.aiCalls.length, r.state.aiCalls[0]?.model, typeof r.state.aiCalls[0]?.input?.instructions], [1, L.AI_MODEL, 'string']);
}

// 한국어 원문 → KO 칸 원문 · EN 칸 번역, 숫자 검사도 같은 방향
{
  const kr = '반암이 9월 3일부터 SEMICON Taiwan 2026 부스 12에서 신제품을 선보입니다. 많은 관심 부탁드립니다! #SEMICONTaiwan';
  const en = 'VanaM will showcase new products at SEMICON Taiwan 2026, booth 12, starting September 3. We look forward to your interest! #SEMICONTaiwan';
  const r = await run({ body: [post('2026-12-14T05:00:00Z', kr)], dry: true, embed: () => ({ status: 200, html: embedHtml(kr) }), ai: aiGood('VanaM at SEMICON Taiwan 2026', 'SEMICON Taiwan 2026 참가', en) });
  const j = r.out.drafts?.[0]?.json ?? {};
  eq('한국어 원문: body=번역 · body_ko=원문 · 번역 확인 불필요', [j.body, j.body_ko, r.out.drafts?.[0]?.needsReview], [en, kr, false]);
  ok('한국어 원문: AI 방향 Korean → English', r.state.aiCalls[0]?.input?.instructions.includes('Korean → English'));
}

// 실제 게시 — 2건 한 커밋 · D1 · 알림 · 리포스트(원문 없음) · 대조 불가
{
  const d = fakeD1();
  const t1 = 'Thank you everyone who visited booth 60643!';
  const r = await run({
    d,
    body: { posts: [post('2026-12-15T01:00:00Z', t1), post('2026-12-14T01:00:00Z', '', { reshareContext: { parent: 'urn:li:share:5' } })] },
    embed: (u) => (u.includes(idAt('2026-12-15T01:00:00Z')) ? { status: 999 } : { status: 200, html: embedHtml('') }),
    ai: aiGood('Thank You for Visiting Our Booth', '부스 방문에 감사드립니다', '60643번 부스를 방문해 주신 모든 분께 감사드립니다!'),
  });
  eq('게시: 처리 결과(오래된 글부터)', r.out.processed.map((p) => [p.status, p.slug]), [['published', 'shared-on-linkedin-december-14-2026'], ['published', 'thank-you-for-visiting-our-booth']]);
  eq('게시: 커밋 sha', r.out.commit, 'commit1');
  const posts = r.state.ghCalls.filter((c) => c.m !== 'GET' || !c.path.startsWith('/contents/')).map((c) => `${c.m} ${c.path.replace(/\/git\/commits\/\w+/, '/git/commits/:sha')}`);
  eq('게시: Git Data API 순서(blob 2 → ref → commit → tree → commit → ref 갱신)', posts, ['POST /git/blobs', 'POST /git/blobs', 'GET /git/ref/heads/main', 'GET /git/commits/:sha', 'POST /git/trees', 'POST /git/commits', 'PATCH /git/refs/heads/main']);
  const tree = r.state.ghCalls.find((c) => c.path === '/git/trees').b;
  eq('게시: 트리(base_tree 위 · 파일 2개)', [tree.base_tree, tree.tree.map((t) => [t.path, t.mode, t.type])], ['tree0', [['src/content/blog/shared-on-linkedin-december-14-2026.json', '100644', 'blob'], ['src/content/blog/thank-you-for-visiting-our-booth.json', '100644', 'blob']]]);
  const cm = r.state.ghCalls.find((c) => c.m === 'POST' && c.path === '/git/commits').b;
  eq('게시: 커밋 메시지 첫 줄 · 부모', [cm.message.split('\n')[0], cm.parents], ['blog(auto): LinkedIn 글 2건 자동 게시 — shared-on-linkedin-december-14-2026, thank-you-for-visiting-our-booth', ['head1']]);
  eq('게시: ref 갱신 force:false', r.state.ghCalls.find((c) => c.m === 'PATCH').b, { sha: 'commit1', force: false });
  const blob = JSON.parse(r.state.ghCalls.find((c) => c.path === '/git/blobs').b.content);
  eq('게시: 리포스트 JSON(표준 문장 · 높이 필드 없음 · 고정 제목)', [blob.body, blob.body_ko, blob.embedHeight, blob.embedHeightMobile, blob.title, blob.title_ko], [L.REPOST_BODY.en, L.REPOST_BODY.ko, undefined, undefined, 'Shared on LinkedIn — December 14, 2026', 'LinkedIn 공유 — 2026년 12월 14일']);
  eq('게시: 리포스트는 AI 를 부르지 않는다(AI 1회)', r.state.aiCalls.length, 1);
  eq('게시: D1 published 2건', [...d.rows.values()].map((x) => [x.status, x.slug, x.commit_sha]).sort(), [['published', 'shared-on-linkedin-december-14-2026', 'commit1'], ['published', 'thank-you-for-visiting-our-booth', 'commit1']]);
  eq('게시: 알림 1건(linkedin 채널)', r.state.chats.map((c) => c.channel), ['linkedin']);
  const msg = r.state.chats[0]?.text ?? '';
  ok('게시 알림: 제목·한국어 주소·원문 주소·배포 안내·대조 불가 표시', msg.includes('부스 방문에 감사드립니다') && msg.includes('https://vanam.co.kr/ko/blog/thank-you-for-visiting-our-booth/') && msg.includes(`https://www.linkedin.com/feed/update/urn:li:share:${idAt('2026-12-15T01:00:00Z')}/`) && msg.includes('배포 반영까지 몇 분') && msg.includes('LinkedIn 대조 불가(http_999)'), msg);
  ok('게시: 외부 하위 요청 50개 이하', r.out.subrequests <= 50 && r.out.subrequests > 0, String(r.out.subrequests));
  // 같은 글을 다시 보내면 D1 published 로 건너뛴다
  const again = await run({ d, body: { posts: [post('2026-12-15T01:00:00Z', t1)] } });
  eq('다시 보냄 → D1 published 로 건너뜀', [again.out.skippedExisting, again.out.processed.length, again.state.aiCalls.length], [1, 0, 0]);
}

// LinkedIn 대조 불일치 → pending · 시도 3회 → failed · 알림
{
  const d = fakeD1();
  const body = { posts: [post('2026-12-15T02:00:00Z', 'Hello from VanaM at booth 7')] };
  const embed = () => ({ status: 404 });
  const r1 = await run({ d, body, embed });
  eq('불일치: pending · 시도 1 · AI 안 부름 · 커밋 없음', [r1.out.processed[0]?.status, r1.out.processed[0]?.reason, [...d.rows.values()][0].attempts, r1.state.aiCalls.length, r1.state.ghCalls.length], ['pending', 'linkedin_mismatch:http_404', 1, 0, 0]);
  ok('불일치: 실패 알림(원인·글 번호)', r1.state.chats[0]?.text.includes('LinkedIn 자동 게시 실패') && r1.state.chats[0]?.text.includes('linkedin_mismatch:http_404') && r1.state.chats[0]?.text.includes('urn:li:share:'));
  await run({ d, body, embed });
  const r3 = await run({ d, body, embed });
  eq('불일치 3회 → failed · 알림에 재시도 멈춤', [r3.out.processed[0]?.status, [...d.rows.values()][0].status, r3.state.chats[0]?.text.includes('자동 재시도 멈춤')], ['failed', 'failed', true]);
  const r4 = await run({ d, body, embed });
  eq('failed 는 다시 처리하지 않는다', [r4.out.processed.length, r4.out.errors.map((e) => e.reason)], [0, ['failed_3_attempts']]);
  const nv = await run({ dry: true, body, embed: () => ({ status: 200, html: '<html><title>x</title><p>Other company</p></html>' }) });
  eq('불일치: 반암 글이 아님', nv.out.processed[0]?.reason, 'linkedin_mismatch:not_vanam');
  const bd = await run({ dry: true, body, embed: () => ({ status: 200, html: embedHtml('Something else entirely written here') }) });
  eq('불일치: 본문이 다름', bd.out.processed[0]?.reason, 'linkedin_mismatch:body_differs');
  const to = await run({ dry: true, body, embed: () => 'throw', ai: aiGood('Hello From VanaM', '반암 인사', '7번 부스에서 반암이 인사드립니다') });
  eq('차단됨(시간 초과) → 게시 진행 · 대조 표시', [to.out.processed[0]?.status, to.out.drafts?.[0]?.check], ['dry_run', 'blocked:timeout']);
}

// 번역 숫자 불일치 2회 → 번역 칸에 원문 · 번역 확인 알림
{
  const src = 'We met 25 partners at booth 60643.';
  const plain = src;
  const r = await run({ body: [post('2026-12-15T03:00:00Z', src)], embed: () => ({ status: 200, html: embedHtml(plain) }), ai: aiGood('Meeting Partners at Our Booth', '부스에서 만난 파트너들', '부스에서 파트너들을 만났습니다.') });
  eq('숫자 불일치: AI 2회(재생성 1회)', r.state.aiCalls.length, 2);
  ok('숫자 불일치: 재생성 요청에 숫자 안내', r.state.aiCalls[1]?.input?.instructions.includes('Copy every number exactly'));
  const blob = JSON.parse(r.state.ghCalls.find((c) => c.path === '/git/blobs')?.b.content ?? '{}');
  eq('숫자 불일치: body_ko 에 원문(EN)', [blob.body, blob.body_ko], [src, src]);
  eq('숫자 불일치: 게시 알림 + 번역 확인 알림', r.state.chats.map((c) => [c.text.includes('LinkedIn 글 자동 게시 — 1건'), c.text.includes('번역 확인 필요 — 1건')]), [[true, false], [false, true]]);
  ok('숫자 불일치: 알림 사유 = 숫자 불일치', r.state.chats[1]?.text.includes('사유: 숫자 불일치') && !r.state.chats[1]?.text.includes('번역 안 됨'));
  ok('숫자 불일치: 재생성 안내에 언어 문구 없음', !r.state.aiCalls[1]?.input?.instructions.includes('MUST translate the post'));
}

// 번역 안 됨(원문 그대로) 2회 → 번역 칸에 원문 · 번역 확인 알림(사유: 번역 안 됨) — 2026-12-17 운영 시험 사례
{
  const src = 'VanaM is heading to SEMICON Taiwan 2026! Visit us at booth 12 from September 3 to learn about our thin-film solutions. #SEMICONTaiwan';
  const r = await run({ body: [post('2026-12-15T04:00:00Z', src)], embed: () => ({ status: 200, html: embedHtml(src) }), ai: aiGood('VanaM at SEMICON Taiwan 2026', 'SEMICON Taiwan 2026 참가', src) });
  eq('번역 안 됨: AI 2회(재생성 1회 — 글당 최대 2번 그대로)', r.state.aiCalls.length, 2);
  const note = r.state.aiCalls[1]?.input?.instructions ?? '';
  eq('번역 안 됨: 재생성 안내 = 한국어로 번역하라 · 숫자 문구 없음', [note.includes('You MUST translate the post into Korean'), note.includes('Copy every number exactly')], [true, false]);
  ok('번역 안 됨: 첫 요청에는 재생성 안내 없음', !(r.state.aiCalls[0]?.input?.instructions ?? '').includes('NOTE:'));
  const blob = JSON.parse(r.state.ghCalls.find((c) => c.path === '/git/blobs')?.b.content ?? '{}');
  eq('번역 안 됨: body_ko 에 원문 · 제목은 AI 제목', [blob.body, blob.body_ko, blob.title_ko], [src, src, 'SEMICON Taiwan 2026 참가']);
  eq('번역 안 됨: 게시 알림 + 번역 확인 알림', r.state.chats.map((c) => [c.text.includes('LinkedIn 글 자동 게시 — 1건'), c.text.includes('번역 확인 필요 — 1건')]), [[true, false], [false, true]]);
  ok('번역 안 됨: 알림 사유 = 번역 안 됨(한국어)', r.state.chats[1]?.text.includes('사유: 번역 안 됨(한국어로 번역되지 않음)') && !r.state.chats[1]?.text.includes('숫자 불일치'));
  // 알림이 안 가도 남도록: 응답 processed · 커밋 메시지에도 번역 확인 필요
  eq('번역 안 됨: 응답 processed 에 needsReview · reviewReason', [r.out.processed[0]?.needsReview, r.out.processed[0]?.reviewReason], [true, '번역 안 됨(한국어로 번역되지 않음)']);
  ok('번역 안 됨: 커밋 메시지에 번역 확인 필요(사유)', r.state.ghCalls.find((c) => c.m === 'POST' && c.path === '/git/commits')?.b.message.includes('번역 확인 필요[원문 삽입](번역 안 됨(한국어로 번역되지 않음))'));
  // 시험 모드 응답에도 사유가 남는다
  const dr = await run({ dry: true, body: [post('2026-12-15T04:10:00Z', src)], embed: () => ({ status: 200, html: embedHtml(src) }), ai: aiGood('VanaM at SEMICON Taiwan 2026', 'SEMICON Taiwan 2026 참가', src) });
  eq('번역 안 됨(시험 모드): needsReview · reviewReason', [dr.out.drafts?.[0]?.needsReview, dr.out.drafts?.[0]?.reviewReason], [true, '번역 안 됨(한국어로 번역되지 않음)']);
  // 첫 번째는 원문 그대로, 재생성은 정상 번역 → 정상 게시
  const ko = '반암이 SEMICON Taiwan 2026에 갑니다! 9월 3일부터 12번 부스에서 박막 솔루션을 만나 보세요. #SEMICONTaiwan';
  const fix = await run({ dry: true, body: [post('2026-12-15T04:20:00Z', src)], embed: () => ({ status: 200, html: embedHtml(src) }), ai: (i) => aiGood('VanaM at SEMICON Taiwan 2026', 'SEMICON Taiwan 2026 참가', i === 0 ? src : ko)() });
  eq('번역 안 됨 → 재생성 정상: 번역 확인 불필요 · body_ko = 번역', [fix.state.aiCalls.length, fix.out.drafts?.[0]?.needsReview, fix.out.drafts?.[0]?.reviewReason, fix.out.drafts?.[0]?.json.body_ko], [2, false, null, ko]);
  // 첫 시도 원문 그대로 · 재생성은 번역했지만 숫자 틀림 → 두 사유 모두 알림
  const both = await run({ dry: true, body: [post('2026-12-15T04:22:00Z', src)], embed: () => ({ status: 200, html: embedHtml(src) }), ai: (i) => aiGood('VanaM at SEMICON Taiwan 2026', 'SEMICON Taiwan 2026 참가', i === 0 ? src : ko.replace('2026', '2025'))() });
  eq('원문 그대로 → 재생성 숫자 틀림: 두 사유 모두', [both.out.drafts?.[0]?.needsReview, both.out.drafts?.[0]?.reviewReason], [true, '번역 안 됨(한국어로 번역되지 않음) · 숫자 불일치(원문과 번역의 숫자가 다름)']);
  // 첫 시도 원문 그대로 · 재생성 호출 실패 → 사유에 재생성 호출 실패
  const rerr = await run({ dry: true, body: [post('2026-12-15T04:23:00Z', src)], embed: () => ({ status: 200, html: embedHtml(src) }), ai: (i) => (i === 0 ? aiGood('VanaM at SEMICON Taiwan 2026', 'SEMICON Taiwan 2026 참가', src)() : new Error('InferenceUpstreamError')) });
  eq('원문 그대로 → 재생성 호출 실패: 사유에 남김', [rerr.out.drafts?.[0]?.needsReview, rerr.out.drafts?.[0]?.reviewReason], [true, '번역 안 됨(한국어로 번역되지 않음) · 재생성 호출 실패']);
  // 첫 응답이 JSON 아님 → 재생성 안내 = JSON 으로 답하라(번역 문구 아님) · 재생성 정상이면 정상 게시
  const brk = await run({ dry: true, body: [post('2026-12-15T04:24:00Z', src)], embed: () => ({ status: 200, html: embedHtml(src) }), ai: (i) => (i === 0 ? { response: 'garbage' } : aiGood('VanaM at SEMICON Taiwan 2026', 'SEMICON Taiwan 2026 참가', ko)()) });
  const brkNote = brk.state.aiCalls[1]?.input?.instructions ?? '';
  eq('첫 응답 깨짐 → 재생성 안내 JSON · 정상 게시', [brkNote.includes('not a valid JSON object'), brkNote.includes('MUST translate'), brk.out.drafts?.[0]?.needsReview], [true, false, false]);
  // 첫 응답에 제목이 빠짐(번역은 정상) → 재생성 안내는 제목만, 번역 문구 없음
  const nt = await run({ dry: true, body: [post('2026-12-15T04:25:00Z', src)], embed: () => ({ status: 200, html: embedHtml(src) }), ai: (i) => aiGood(i === 0 ? '' : 'VanaM at SEMICON Taiwan 2026', 'SEMICON Taiwan 2026 참가', ko)() });
  const ntNote = nt.state.aiCalls[1]?.input?.instructions ?? '';
  eq('제목 빠짐 → 재생성 안내 = 제목 · 번역/숫자 문구 없음 · 정상 게시', [ntNote.includes('missing "title_en"'), ntNote.includes('MUST translate'), ntNote.includes('Copy every number'), nt.out.drafts?.[0]?.needsReview], [true, false, false, false]);
  // 영어 해시태그가 많은 한국어 원문 → 한국어 칸에 원문 · 영어 칸에 번역(예전 detectLang 은 영어로 봤다)
  const krT = '반암이 박막 신제품을 공개했습니다. 감사합니다! #ThinFilm #Semiconductor #Materials #Innovation #DeepTech #Startup #Korea #Rochester #Photonics #Luminate #SPIE #CES2026';
  const enT = 'VanaM has unveiled a new thin-film product. Thank you! #ThinFilm #Semiconductor #Materials #Innovation #DeepTech #Startup #Korea #Rochester #Photonics #Luminate #SPIE #CES2026';
  const kt = await run({ dry: true, body: [post('2026-12-15T04:28:00Z', krT)], embed: () => ({ status: 200, html: embedHtml(krT) }), ai: aiGood('VanaM Unveils New Thin-Film Product', '반암 박막 신제품 공개', enT) });
  eq('해시태그 많은 한국어 원문: body_ko = 원문 · body = 번역 · 확인 불필요 · 방향 한→영', [kt.out.drafts?.[0]?.json.body_ko, kt.out.drafts?.[0]?.json.body, kt.out.drafts?.[0]?.needsReview, kt.state.aiCalls[0]?.input?.instructions.includes('Korean → English')], [krT, enT, false, true]);
  // 한국어 원문이 한국어로 돌아오면 → 재생성 안내는 영어로
  const kr = '반암이 9월 3일부터 SEMICON Taiwan 2026 부스 12에서 신제품을 선보입니다. 많은 관심 부탁드립니다! #SEMICONTaiwan';
  const kk = await run({ dry: true, body: [post('2026-12-15T04:30:00Z', kr)], embed: () => ({ status: 200, html: embedHtml(kr) }), ai: aiGood('VanaM at SEMICON Taiwan 2026', 'SEMICON Taiwan 2026 참가', kr) });
  eq('한국어 원문 그대로: 재생성 안내 영어 · 번역 확인(영어) · body = 원문', [kk.state.aiCalls[1]?.input?.instructions.includes('You MUST translate the post into English'), kk.out.drafts?.[0]?.reviewReason, kk.out.drafts?.[0]?.json.body], [true, '번역 안 됨(영어로 번역되지 않음)', kr]);
}

// AI 특수 문자 정리 — 2026-12-17 운영 시험 사례(한→영 번역의 U+2011). 숫자·언어 검사·slug 보다 먼저
{
  const kr = '반암의 박막 연구와 생산을 잇는 고부가가치 솔루션을 소개합니다. 9월 3일 부스 12에서 뵙겠습니다.';
  const en = 'Introducing VanaM\u2019s higher\u2011value Thin\u2011Film solutions that bridge research\u2011manufacturing.\u00a0See you at booth 12 on September 3.';
  const r = await run({ dry: true, body: [post('2026-12-15T05:00:00Z', kr)], embed: () => ({ status: 200, html: embedHtml(kr) }), ai: aiGood('VanaM Thin\u2011Film Solutions', '반암 박막\u00a0솔루션', en) });
  const j = r.out.drafts?.[0]?.json ?? {};
  eq('문자 정리(흐름): 제목·번역의 U+2011·U+00A0 정리 · 둥근 따옴표 유지 · 원문 그대로', [j.title, j.title_ko, j.body, j.body_ko, r.out.drafts?.[0]?.path],
    ['VanaM Thin-Film Solutions', '반암 박막 솔루션', 'Introducing VanaM\u2019s higher-value Thin-Film solutions that bridge research-manufacturing. See you at booth 12 on September 3.', kr, 'src/content/blog/vanam-thin-film-solutions.json']);
  eq('문자 정리(흐름): AI 1회 · 번역 확인 불필요', [r.state.aiCalls.length, r.out.drafts?.[0]?.needsReview], [1, false]);
  // 원문에 U+2011 이 있으면 번역의 U+2011 도 그대로
  const src2 = 'Our Thin\u2011Film line is ready for mass production at booth 7. Thank you to all our partners!';
  const ko2 = '반암의 Thin\u2011Film 라인이 7번 부스에서 양산 준비를 마쳤습니다. 모든 파트너 여러분께 감사드립니다!';
  const r2 = await run({ dry: true, body: [post('2026-12-15T05:10:00Z', src2)], embed: () => ({ status: 200, html: embedHtml(src2) }), ai: aiGood('Thin\u2011Film Line Ready', 'Thin\u2011Film 라인 양산 준비', ko2) });
  const j2 = r2.out.drafts?.[0]?.json ?? {};
  eq('문자 정리(흐름): 원문에 U+2011 이 있으면 제목·번역 모두 유지', [j2.title, j2.title_ko, j2.body_ko, j2.body], ['Thin\u2011Film Line Ready', 'Thin\u2011Film 라인 양산 준비', ko2, src2]);
}

// AI 한도 초과 → pending(시도 안 셈) · 나머지 글도 pending · 알림
{
  const d = fakeD1();
  const body = [post('2026-12-15T04:00:00Z', 'Post one'), post('2026-12-15T05:00:00Z', 'Post two')];
  const r = await run({ d, body, embed: (u) => ({ status: 200, html: embedHtml(u.includes(idAt('2026-12-15T04:00:00Z')) ? 'Post one' : 'Post two') }), ai: () => new Error('4006: daily free allocation of 10,000 neurons exceeded') });
  eq('AI 한도: 처리 결과', r.out.processed.map((p) => [p.status, p.reason]), [['pending', 'ai_quota'], ['pending', 'ai_quota']]);
  eq('AI 한도: 두 번째 글은 AI 를 부르지 않고 pending', [r.out.pending.map((p) => p.reason).sort(), r.state.aiCalls.length], [['ai_quota', 'ai_quota'], 1]);
  eq('AI 한도: 두 글 모두 처리 중 표시가 풀림', [...d.rows.values()].map((x) => x.last_error), ['ai_quota', 'ai_quota']);
  eq('AI 한도: 시도 횟수는 세지 않는다', [...d.rows.values()].map((x) => x.attempts), [0, 0]);
  ok('AI 한도: 실패 알림', r.state.chats.some((c) => c.text.includes('ai_quota')));
  const e = await run({ body: [post('2026-12-15T06:00:00Z', 'Post three')], embed: () => ({ status: 200, html: embedHtml('Post three') }), ai: () => new Error('InferenceUpstreamError') });
  eq('AI 기타 오류: messages 형식으로 한 번 더 → 그래도 실패면 pending(오류 이름만)', [e.state.aiCalls.length, Array.isArray(e.state.aiCalls[1]?.input?.messages), e.out.processed[0]?.reason], [2, true, 'ai_error:Error']);
  const bad = await run({ dry: true, body: [post('2026-12-15T06:30:00Z', 'Post four')], embed: () => ({ status: 200, html: embedHtml('Post four') }), ai: () => ({ response: 'I cannot do that' }) });
  eq('AI 응답이 JSON 아님 → pending(ai_bad_output)', bad.out.processed[0]?.reason, 'ai_bad_output');
}

// 3건 제한 · 같은 요청 안 같은 글 · 토큰 없음 · 금지 문자열 · ref 충돌 재시도 · 처리 중 표시 · 제목·slug 충돌
{
  const many = [5, 1, 4, 2, 3].map((h) => post(`2026-12-16T0${h}:00:00Z`, `Update number ${h}`));
  const aiN = (i, input) => ({ response: JSON.stringify({ title_en: `Update ${input.input.slice(-1)} From Vanam`, title_ko: `소식 ${input.input.slice(-1)}`, translation: `소식 ${input.input.slice(-1)}번` }) });
  const r = await run({ dry: true, body: many, embed: (u) => { const h = [1, 2, 3, 4, 5].find((x) => u.includes(idAt(`2026-12-16T0${x}:00:00Z`))); return { status: 200, html: embedHtml(`Update number ${h}`) }; }, ai: aiN });
  eq('3건 제한: 오래된 3건 처리 · 2건 pending(limit)', [r.out.processed.map((p) => p.slug), r.out.pending.map((p) => p.reason)], [['update-1-from-vanam', 'update-2-from-vanam', 'update-3-from-vanam'], ['limit', 'limit']]);
  const sameTwice = [post('2026-12-16T07:00:00Z', 'Same'), { ...post('2026-12-16T07:00:01Z', 'Same'), id: `urn:li:activity:${idAt('2026-12-16T07:00:01Z')}` }];
  const s = await run({ dry: true, body: sameTwice, embed: () => ({ status: 200, html: embedHtml('Same') }), ai: aiGood('Same Post Title Here', '같은 글', '같은') });
  eq('같은 요청의 같은 글(다른 URN·1초 차) → 하나만', [s.out.processed.length, s.out.skippedExisting], [1, 1]);
  const nt = await run({ env: { GITHUB_BLOG_TOKEN: '' }, body: [post('2026-12-16T08:00:00Z', 'x')] });
  eq('토큰 없음 → pending · AI·LinkedIn 안 부름 · 알림', [nt.out.processed[0]?.reason, nt.state.aiCalls.length, nt.state.embedCalls.length, nt.state.chats.length], ['no_github_token', 0, 0, 1]);
  const bad = `Our webhook is https://${WEBHOOK_HOST}/v1/x`;
  const fb = await run({ body: [post('2026-12-16T09:00:00Z', bad)], embed: () => ({ status: 200, html: embedHtml(bad) }), ai: aiGood('A Strange Post Title', '이상한 글', `웹훅은 https://${WEBHOOK_HOST}/v1/x 입니다`) });
  eq('금지 문자열 → failed · 커밋 없음', [fb.out.processed[0]?.status, fb.out.processed[0]?.reason, fb.state.ghCalls.filter((c) => c.m !== 'GET').length], ['failed', 'forbidden_text:chat-webhook-host', 0]);
  const cf = await run({ body: [post('2026-12-16T10:00:00Z', 'Conflict test post')], embed: () => ({ status: 200, html: embedHtml('Conflict test post') }), ai: aiGood('Conflict Test Post', '충돌 시험', '충돌 시험 글'), gh: (m, path, b, n) => (m === 'PATCH' && n === 1 ? { status: 422, body: { message: 'Update is not a fast forward' } } : null) });
  eq('ref 충돌 1회 → 최신 main 위에서 재시도 성공', [cf.out.commit, cf.state.ghCalls.filter((c) => c.m === 'PATCH').length, cf.state.ghCalls.filter((c) => c.path === '/git/blobs').length], ['commit1', 2, 1]);
  const cf2 = await run({ body: [post('2026-12-16T11:00:00Z', 'Conflict twice')], embed: () => ({ status: 200, html: embedHtml('Conflict twice') }), ai: aiGood('Conflict Twice Post', '두 번 충돌', '두 번 충돌'), gh: (m) => (m === 'PATCH' ? { status: 422 } : null) });
  eq('ref 충돌 2회 → pending · 실패 알림', [cf2.out.processed[0]?.status, cf2.out.processed[0]?.reason, cf2.state.chats.length], ['pending', 'github_commit_failed:ref_update:http_422', 1]);
  const busyUrn = `urn:li:share:${idAt('2026-12-16T12:00:00Z')}`;
  const busy = await run({ d: fakeD1([{ urn: busyUrn, ts_ms: 1, status: 'pending', last_error: 'processing', updated_at: new Date().toISOString() }]), body: [post('2026-12-16T12:00:00Z', 'busy')] });
  eq('처리 중 표시가 살아 있으면 건너뜀(in_progress)', [busy.out.pending.map((p) => p.reason), busy.state.aiCalls.length], [['in_progress'], 0]);
  const taken = await run({ dry: true, body: [post('2026-12-16T13:00:00Z', 'Thank you SelectUSA')], embed: () => ({ status: 200, html: embedHtml('Thank you SelectUSA') }), ai: aiGood('Thank You, SelectUSA', 'SelectUSA에 감사드리며', 'SelectUSA에 감사드립니다'),
    gh: (m, path) => (path.includes('thank-you-selectusa-december-2026.json') ? { status: 200, body: {} } : null) });
  eq('제목 중복 → 구분어 · slug 저장소에 있으면 -2', [taken.out.processed[0]?.title, taken.out.processed[0]?.title_ko, taken.out.processed[0]?.slug], ['Thank You, SelectUSA — December 2026', 'SelectUSA에 감사드리며 — 2026년 12월', 'thank-you-selectusa-december-2026-2']);
}

// 리뷰 반영 — 두 번 게시 막기 · 실패 정책
{
  const P = (iso, t) => [post(iso, t)];
  const E = (t) => () => ({ status: 200, html: embedHtml(t) });
  // ref 갱신 응답이 끊겼지만 GitHub 에는 반영됨 → main 을 다시 읽어 성공 처리
  let refReads = 0;
  const to = await run({ body: P('2026-12-16T14:00:00Z', 'Timeout post'), embed: E('Timeout post'), ai: aiGood('Timeout Post Title', '시간 초과 글', '시간 초과 글'),
    gh: (m, path) => {
      if (m === 'PATCH') return 'throw';
      if (m === 'GET' && path === '/git/ref/heads/main') return ++refReads === 1 ? { status: 200, body: { object: { sha: 'head1' } } } : { status: 200, body: { object: { sha: 'commit1' } } };
      return null;
    } });
  eq('ref 갱신 시간 초과 + main 이 우리 커밋 → 게시 성공', [to.out.processed[0]?.status, to.out.commit], ['published', 'commit1']);
  // 재시도 때 그사이 같은 경로가 생기면 덮어쓰지 않는다
  let contentsN = 0;
  const sc = await run({ body: P('2026-12-16T15:00:00Z', 'Slug race'), embed: E('Slug race'), ai: aiGood('Slug Race Post', '경합 글', '경합 글'),
    gh: (m, path, b, n) => (m === 'PATCH' && n === 1 ? { status: 422 } : m === 'GET' && path.startsWith('/contents/') ? (++contentsN === 1 ? { status: 404 } : { status: 200, body: {} }) : null) });
  eq('충돌 재시도 중 같은 경로가 생김 → 덮어쓰지 않고 pending', [sc.out.processed[0]?.reason, sc.state.ghCalls.filter((c) => c.m === 'PATCH').length], ['github_commit_failed:slug_conflict', 1]);
  // 커밋 성공 뒤 D1 기록 2번 실패 → 'committing' 표시가 남고, 다음 요청은 저장소에서 찾아 기록만 한다
  const d = fakeD1();
  const urn = `urn:li:share:${idAt('2026-12-16T16:00:00Z')}`;
  const r1 = await run({ d, body: P('2026-12-16T16:00:00Z', 'Committed post'), embed: E('Committed post'), ai: aiGood('Committed Post Title', '커밋된 글', '커밋된 글'), failPublish: 2 });
  eq('D1 게시 기록 2회 실패 → 게시는 됨 · committing 표시 · 알림', [r1.out.processed[0]?.status, d.rows.get(urn)?.last_error, d.rows.get(urn)?.slug, r1.state.chats.some((c) => c.text.includes('d1_publish_record_failed'))], ['published', 'committing', 'committed-post-title', true]);
  d.rows.get(urn).updated_at = '2000-01-01T00:00:00.000Z'; // 10분 지남
  const r2 = await run({ d, body: P('2026-12-16T16:00:00Z', 'Committed post'), embed: E('Committed post'), ai: aiGood('X', 'Y', 'Z'), gh: (m, path) => (path.includes('committed-post-title.json') ? { status: 200, body: {} } : null) });
  eq('다음 요청: 저장소에 있음 → published 로 기록만(AI·커밋 없음)', [r2.out.processed[0]?.reason, d.rows.get(urn)?.status, r2.state.aiCalls.length, r2.state.ghCalls.filter((c) => c.m !== 'GET').length], ['recovered_existing_commit', 'published', 0, 0]);
  const r1b = await run({ d: fakeD1(), body: P('2026-12-16T16:30:00Z', 'Retry rec'), embed: E('Retry rec'), ai: aiGood('Retry Record Post', '재기록', '재기록'), failPublish: 1 });
  eq('D1 게시 기록 1회 실패 → 한 번 더 해서 성공(알림은 게시 1건만)', [r1b.out.errors, r1b.state.chats.length], [[], 1]);
  // 커밋 직전 표시가 살아 있으면 다른 요청이 가져가지 않는다
  const busyD = fakeD1([{ urn, ts_ms: 1, status: 'pending', last_error: 'committing', slug: 's-s-s', updated_at: new Date().toISOString() }]);
  busyD.rows.get(urn).status = 'pending';
  const busy = await run({ d: busyD, body: P('2026-12-16T16:00:00Z', 'Committed post') });
  eq('committing 10분 안 → in_progress', busy.out.pending.map((p) => p.reason), ['in_progress']);
  // 커밋 직전 표시 실패 → 커밋하지 않는다
  const mk = await run({ body: P('2026-12-16T17:00:00Z', 'Mark fail'), embed: E('Mark fail'), ai: aiGood('Mark Fail Post', '표시 실패', '표시 실패'), failMark: true });
  eq('커밋 직전 표시 실패 → 커밋 없음 · pending', [mk.out.processed[0]?.reason, mk.state.ghCalls.filter((c) => c.m !== 'GET').length], ['d1_mark_failed', 0]);
  // 토큰 거부(401) → 시도 횟수 안 셈 · 나머지 글은 AI 를 부르지 않는다
  const d2 = fakeD1();
  const two = [post('2026-12-16T18:00:00Z', 'Tok one'), post('2026-12-16T19:00:00Z', 'Tok two')];
  const tk = await run({ d: d2, body: two, embed: (u) => ({ status: 200, html: embedHtml(u.includes(idAt('2026-12-16T18:00:00Z')) ? 'Tok one' : 'Tok two') }), ai: aiGood('Token Post Title', '토큰 글', '토큰 글'), gh: (m, path) => (path.startsWith('/contents/') ? { status: 401 } : null) });
  eq('토큰 거부 → 두 글 모두 pending · AI 1회 · 시도 0', [tk.out.processed.map((p) => p.reason), tk.state.aiCalls.length, [...d2.rows.values()].map((x) => x.attempts)], [['github_token_rejected', 'github_token_rejected'], 1, [0, 0]]);
  // GitHub 커밋 실패는 시도 횟수를 세지 않는다
  const d3 = fakeD1();
  await run({ d: d3, body: P('2026-12-16T20:00:00Z', 'Gh down'), embed: E('Gh down'), ai: aiGood('GitHub Down Post', '깃허브 장애', '깃허브 장애'), gh: (m) => (m === 'POST' ? { status: 502 } : null) });
  eq('커밋 실패 → 시도 0 · pending', [...d3.rows.values()].map((x) => [x.status, x.attempts]), [['pending', 0]]);
  // 재생성이 깨져도 첫 번역으로 '번역 확인 필요' 게시
  const src = 'We met 25 partners at booth 60643.';
  const keep = await run({ dry: true, body: P('2026-12-16T21:00:00Z', src), embed: E(src), ai: (i) => (i === 0 ? aiGood('Partners at Booth', '부스의 파트너', '부스에서 파트너를 만났습니다')() : { response: 'garbage' }) });
  eq('재생성 응답 깨짐 → 첫 결과 + 번역 확인 필요', [keep.out.processed[0]?.status, keep.out.drafts?.[0]?.needsReview, keep.out.drafts?.[0]?.json.title], ['dry_run', true, 'Partners at Booth']);
  const keep2 = await run({ dry: true, body: P('2026-12-16T21:30:00Z', src), embed: E(src), ai: (i) => (i === 0 ? aiGood('Partners Again Here', '파트너 다시', '파트너를 만났습니다')() : new Error('InferenceUpstreamError')) });
  eq('재생성 호출 실패 → 첫 결과 + 번역 확인 필요', [keep2.out.processed[0]?.status, keep2.out.drafts?.[0]?.needsReview], ['dry_run', true]);
  // D1 읽기 실패 → 알림 · 알림 전송 결과를 응답에 남김
  const broken = { prepare: () => ({ bind() { return this; }, all: async () => { throw new Error('x'); }, first: async () => { throw new Error('x'); }, run: async () => { throw new Error('x'); } }) };
  const rd = await run({ d: broken, body: P('2026-12-16T22:00:00Z', 'x'), chatResult: { sent: false, reason: 'no_webhook' } });
  eq('D1 읽기 실패 → 200 · ok:false · 알림 시도 · 전송 결과 기록', [rd.status, rd.out.ok, rd.state.chats.length, rd.out.notified], [200, false, 1, [{ ref: 'failed', sent: false, reason: 'no_webhook' }]]);
}
// 번역 메모리 · 용어만 어긋남 · messages 대체 경로의 추출 옵션 — 실제 사례(새 웹사이트 글)
{
  const at = (iso) => [post(iso, REAL_SRC)];
  const emb = () => ({ status: 200, html: embedHtml(REAL_SRC) });
  const T_EN = 'Thin Films Just a Few Clicks Away', T_KO = '클릭 몇 번으로 만나는 박막';
  // 시험 모드 · 정상 번역: 지시문에 번역 메모리 예시 3편(EN → KO) · 응답에 예시 slug
  const good = await run({ dry: true, body: at('2026-12-17T01:00:00Z'), embed: emb, ai: aiGood(T_EN, T_KO, realKo('박막')) });
  const want = TM.selectTmExamples(TM_ROWS, { source: REAL_SRC, srcLang: 'en' }).examples;
  const ins = good.state.aiCalls[0]?.input?.instructions ?? '';
  eq('흐름(번역 메모리): AI 1회 · 응답 memory = 고른 3편 · 확인 불필요', [good.state.aiCalls.length, good.out.drafts?.[0]?.memory?.slugs, good.out.drafts?.[0]?.memory?.fallback, good.out.drafts?.[0]?.needsReview, good.out.drafts?.[0]?.reviewAction], [1, want.map((e) => e.slug), false, false, null]);
  ok('흐름(번역 메모리): 지시문에 예시 원문·번역이 EN → KO 로 들어 있다', want.every((e) => ins.includes(e.source) && ins.includes(e.translation)) && ins.indexOf('[Example 1 — English original]') < ins.indexOf('[Example 1 — Korean translation]'));
  // 용어만 2번 어긋남 → 번역 유지 · needsReview · 사유 용어 · 처리 = AI 번역 그대로
  const bad = realKo('얇은 필름');
  const r = await run({ body: at('2026-12-17T02:00:00Z'), embed: emb, ai: aiGood(T_EN, T_KO, bad) });
  eq('용어만 2회 실패: AI 2회(재생성 1회)', r.state.aiCalls.length, 2);
  const note = r.state.aiCalls[1]?.input?.instructions ?? '';
  eq('용어만 2회 실패: 재생성 안내 = 박막 · 숫자·언어 문구 없음 · 같은 예시', [note.includes('Translate thin film / thin films / thin-film as "박막"'), note.includes('Copy every number exactly'), note.includes('MUST translate the post'), want.every((e) => note.includes(e.source))], [true, false, false, true]);
  const blob = JSON.parse(r.state.ghCalls.find((c) => c.path === '/git/blobs')?.b.content ?? '{}');
  eq('용어만 2회 실패: 번역은 그대로(원문으로 바꾸지 않음)', [blob.body, blob.body_ko], [REAL_SRC, bad]);
  eq('용어만 2회 실패: 응답 processed needsReview · 사유 · 처리', [r.out.processed[0]?.needsReview, r.out.processed[0]?.reviewReason, r.out.processed[0]?.reviewAction], [true, '용어 확인 필요(thin film ↔ 박막)', 'ai']);
  const rv = r.state.chats.find((c) => c.text.includes('번역 확인 필요 — 1건'))?.text ?? '';
  ok('용어만 2회 실패: 알림 사유 = 용어 확인 필요 · 처리 = AI 번역 그대로', rv.includes('사유: 용어 확인 필요') && rv.includes('처리: AI 번역을 그대로 게시했습니다') && !rv.includes('원문을 그대로 넣었습니다'), rv);
  ok('용어만 2회 실패: 커밋 메시지에 번역 확인 필요(용어)', r.state.ghCalls.find((c) => c.m === 'POST' && c.path === '/git/commits')?.b.message.includes('번역 확인 필요[AI 번역 유지](용어 확인 필요(thin film ↔ 박막))'));
  // 숫자 불일치는 예전처럼 원문 · 처리 = 원문
  const num = await run({ body: at('2026-12-17T02:30:00Z'), embed: emb, ai: aiGood(T_EN, T_KO, realKo('박막').replace('https://vanam.co.kr/', 'https://vanam.co.kr/2')) });
  const nb = JSON.parse(num.state.ghCalls.find((c) => c.path === '/git/blobs')?.b.content ?? '{}');
  const nrv = num.state.chats.find((c) => c.text.includes('번역 확인 필요'))?.text ?? '';
  // 원문 삽입 처리면 용어 사유는 적지 않는다(번역 칸이 원문이라 고칠 용어가 없다)
  const numTerm = await run({ dry: true, body: at('2026-12-17T02:40:00Z'), embed: emb, ai: aiGood(T_EN, T_KO, realKo('얇은 필름').replace('https://vanam.co.kr/', 'https://vanam.co.kr/2')) });
  eq('숫자+용어 2회 실패: 원문 삽입 · 사유는 숫자만 · processed reviewAction source', [numTerm.out.drafts?.[0]?.json.body_ko, numTerm.out.drafts?.[0]?.reviewReason, numTerm.out.processed[0]?.reviewAction], [REAL_SRC, '숫자 불일치(원문과 번역의 숫자가 다름)', 'source']);
  eq('숫자 불일치(번역 메모리 이후): body_ko = 원문 · 처리 = 원문', [nb.body_ko, nrv.includes('처리: 번역 칸에 원문을 그대로 넣었습니다'), nrv.includes('사유: 숫자 불일치')], [REAL_SRC, true, true]);
  // 시험 모드: 용어만 어긋남 → reviewAction 'ai'
  const dr = await run({ dry: true, body: at('2026-12-17T03:00:00Z'), embed: emb, ai: aiGood(T_EN, T_KO, bad) });
  eq('용어만 실패(시험 모드): needsReview · reviewAction ai · body_ko 유지', [dr.out.drafts?.[0]?.needsReview, dr.out.drafts?.[0]?.reviewAction, dr.out.drafts?.[0]?.reviewReason, dr.out.drafts?.[0]?.json.body_ko], [true, 'ai', '용어 확인 필요(thin film ↔ 박막)', bad]);
  // 첫 시도 숫자 틀림 → 재생성은 용어만 어긋남: 더 나은 재생성을 쓰고 사유는 그 번역의 것(용어)만
  const numBad = realKo('박막').replace('https://vanam.co.kr/', 'https://vanam.co.kr/2');
  const nt = await run({ dry: true, body: at('2026-12-17T03:10:00Z'), embed: emb, ai: (i) => aiGood(T_EN, T_KO, i === 0 ? numBad : bad)() });
  eq('숫자 틀림 → 재생성 용어만: 재생성 번역 유지 · 사유 용어만', [nt.out.drafts?.[0]?.json.body_ko, nt.out.drafts?.[0]?.reviewAction, nt.out.drafts?.[0]?.reviewReason], [bad, 'ai', '용어 확인 필요(thin film ↔ 박막)']);
  // 첫 시도 용어만 → 재생성 숫자 틀림: 첫 번역 유지
  const tn = await run({ dry: true, body: at('2026-12-17T03:20:00Z'), embed: emb, ai: (i) => aiGood(T_EN, T_KO, i === 0 ? bad : numBad)() });
  eq('용어만 → 재생성 숫자 틀림: 첫 번역 유지 · 사유 용어', [tn.out.drafts?.[0]?.json.body_ko, tn.out.drafts?.[0]?.reviewAction], [bad, 'ai']);
  // 첫 시도 용어만 → 재생성 정상: 확인 불필요
  const tg = await run({ dry: true, body: at('2026-12-17T03:30:00Z'), embed: emb, ai: (i) => aiGood(T_EN, T_KO, i === 0 ? bad : realKo('박막'))() });
  eq('용어만 → 재생성 정상: 확인 불필요 · body_ko = 재생성', [tg.state.aiCalls.length, tg.out.drafts?.[0]?.needsReview, tg.out.drafts?.[0]?.json.body_ko], [2, false, realKo('박막')]);
  // Responses 호출이 실패하면 messages 형식 + 추출 옵션으로 한 번 더(Responses 요청에는 옵션 없음)
  const fb = await run({ dry: true, body: at('2026-12-17T03:40:00Z'), embed: emb, ai: (i) => (i === 0 ? new Error('5006: bad input') : aiGood(T_EN, T_KO, realKo('박막'))()) });
  const [c0, c1] = fb.state.aiCalls.map((c) => c.input);
  // messages 형식 답이 max_tokens 에서 잘리면(finish_reason length) 로그에 남긴다
  const warns = []; const ow = console.warn; console.warn = (...a) => { warns.push(a.join(' ')); };
  try {
    await run({ dry: true, body: at('2026-12-17T03:45:00Z'), embed: emb, ai: (i) => (i === 0 ? new Error('5006') : { choices: [{ finish_reason: 'length', message: { content: '{"title_en": "Thin' } }] }) });
  } finally { console.warn = ow; }
  ok('대체 경로: 잘린 답(finish_reason length)은 로그에 원인을 남긴다', warns.some((w) => w.includes('max_tokens(8192)에서 잘림')), JSON.stringify(warns));
  eq('대체 경로: Responses 요청엔 추출 옵션 없음 · messages 요청엔 temperature·seed·max_tokens · 번역 메모리 지시문 그대로', [c0?.temperature, Array.isArray(c1?.messages), c1?.temperature, c1?.seed, c1?.max_tokens, c1?.messages?.[0]?.content === c0?.instructions, fb.out.drafts?.[0]?.needsReview], [undefined, true, 0.2, 20261217, 8192, true, false]);
  // 한국어 원문 → 지시문 예시가 KO → EN
  const kr = TM_ROWS.find((x) => x.ids.length).ko.replace(/\d+/g, '') + '\n\n반암 소식입니다.';
  const krr = await run({ dry: true, body: [post('2026-12-17T04:00:00Z', kr)], embed: () => ({ status: 200, html: embedHtml(kr) }), ai: aiGood('VanaM News Update Today', '반암 소식', 'VanaM news.') });
  const kins = krr.state.aiCalls[0]?.input?.instructions ?? '';
  ok('흐름(한국어 원문): 예시가 KO 원문 → EN 번역', kins.includes('[Example 1 — Korean original]') && kins.indexOf('[Example 1 — Korean original]') < kins.indexOf('[Example 1 — English translation]') && !kins.includes('English original'));
}

// JSON-LD 출력 이스케이프
{
  const { jsonLdString } = await import('../src/lib/json-ld.js');
  const v = { headline: '</script><script>alert(1)</script>', b: 'R&D' };
  const out = jsonLdString(v);
  eq('JSON-LD: 꺾쇠 이스케이프 · 값은 그대로', [out.includes('<'), out.includes('>'), JSON.parse(out)], [false, false, v]);
  eq('JSON-LD: 꺾쇠 없는 값은 JSON.stringify 와 같다', jsonLdString({ a: '반암 VanaM — "x" & y' }), JSON.stringify({ a: '반암 VanaM — "x" & y' }));
}

if (failed) {
  console.error(`\nLinkedIn 자동 게시 테스트 실패 — ${failed}/${total}건.`);
  process.exit(1);
}
console.log(`✓ LinkedIn 자동 게시 — ${total}건 통과 (정규화·little text·시각·기준 시각·±3초·slug·60자·숫자·언어·금지 문자열·키·스키마·대조 + 수신 API 전체 흐름)`);
