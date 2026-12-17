// scripts/test-sitemap-lastmod-live.mjs — 사이트맵 lastmod 로컬 검사의 "이미 배포된 글자" 예외 테스트
//
//   ① splitByLive(순수 함수): 공개 기록에 같은 지문 → deployed · 다른 지문/없음/못 받음 → local · 날짜 다름 → dateMismatch
//   ② 실제 게이트(check-sitemap-lastmod.mjs)를 지금 dist 로 돌린다 — 기록 파일과 공개 기록만 임시 파일로 바꿔서:
//      a. 기록에 없는 URL + 공개 기록에 같은 지문·날짜          → 통과 (자동 게시 커밋이 배포된 뒤의 로컬 verify)
//      b. 같은 상황인데 공개 기록을 못 받음                      → 실패 (예전과 똑같이)
//      c. 같은 상황인데 공개 기록 형식이 잘못됨                  → 실패
//      d. 화면 글자가 바뀌었는데 공개 기록도 옛 지문(stamp 잊음) → 실패
//      e. 공개 기록 지문은 같은데 날짜가 lastmod 와 다름          → 실패
//      f. 손대지 않은 기록                                      → 통과
//   공개 기록은 파일 경로(SITEMAP_LASTMOD_LIVE_URL)로만 준다 — 네트워크를 쓰지 않는다. npm run build 뒤에 돈다.
//   기준 기록은 저장소의 src/data/sitemap-lastmod.json 이 아니라 지금 dist 의 공개 기록(dist/client/sitemap-lastmod.json)에서 만든다
//   (사이트맵 URL 항목의 hash·date 만 — llms 파일 항목·head 는 뺀다). 공개 기록은 빌드가 지금 dist 의 지문·lastmod 로 쓰므로
//   "지금 dist 와 일치하는 기록"이다. 저장소 기록은 자동 게시 커밋 직후 stamp 전이라 새 글이 없다(2026-12-17 2dc5007 빌드 실패) —
//   이 테스트가 보는 것은 예외 판정 로직(a~f)이지 저장소 기록이 최신인지가 아니다(그건 check-sitemap-lastmod 가 로컬에서 본다).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { splitByLive, isFileKey } from './lib/sitemap-lastmod-lib.mjs';

let total = 0, failed = 0;
function eq(label, got, want) {
  total++;
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failed++;
    console.error(`  ✗ ${label}\n      기대: ${JSON.stringify(want)}\n      실제: ${JSON.stringify(got)}`);
  }
}

// ① 순수 함수
{
  const H = (c) => c.repeat(64);
  const rows = [
    { path: '/a/', hash: H('a'), lastmod: '2026-12-01', status: 'new' },
    { path: '/b/', hash: H('b'), lastmod: '2026-12-02', status: 'changed' },
    { path: '/c/', hash: H('c'), lastmod: '2026-12-03', status: 'new' },
    { path: '/d/', hash: H('d'), lastmod: '2026-12-04', status: 'changed' },
  ];
  const live = { ok: true, record: { '/a/': { hash: H('a'), date: '2026-12-01' }, '/b/': { hash: H('0'), date: '2026-11-01' }, '/d/': { hash: H('d'), date: '2026-11-30' } } };
  const r = splitByLive(rows, live);
  eq('splitByLive: 같은 지문 → deployed', r.deployed.map((x) => x.path), ['/a/', '/d/']);
  eq('splitByLive: 다른 지문·없음 → local', r.local.map((x) => x.path), ['/b/', '/c/']);
  eq('splitByLive: 날짜 다름 → dateMismatch', r.dateMismatch, [{ path: '/d/', lastmod: '2026-12-04', live: '2026-11-30' }]);
  eq('splitByLive: 공개 기록 못 받음 → 전부 local', splitByLive(rows, { ok: false, error: 'x' }).local.length, 4);
  eq('splitByLive: null → 전부 local', splitByLive(rows, null).local.length, 4);
  eq('splitByLive: 지문 없는 행은 local', splitByLive([{ path: '/a/', hash: null, status: 'new' }], live).local.length, 1);
  eq('splitByLive: 프로토타입 키에 속지 않는다', splitByLive([{ path: 'constructor', hash: H('a'), status: 'new' }], live).local.length, 1);
}

// ② 실제 게이트
const DIST = 'dist/client';
const PUB = join(DIST, 'sitemap-lastmod.json');
if (!existsSync(PUB)) {
  console.error('dist/client/sitemap-lastmod.json 이 없다 — npm run build 뒤에 실행하세요');
  process.exit(1);
}
const tmp = mkdtempSync(join(tmpdir(), 'vanam-lastmod-'));
try {
  const pub = JSON.parse(readFileSync(PUB, 'utf8'));
  // 지금 dist 와 일치하는 기준 기록(저장소 기록과 무관)
  const record = Object.fromEntries(Object.entries(pub).filter(([k]) => !isFileKey(k)).map(([k, v]) => [k, { hash: v.hash, date: v.date }]));
  // 블로그 상세 한 편 + 목록 한 곳(새 글이 생기면 함께 바뀌는 페이지)
  const POST = Object.keys(record).find((k) => /^\/blog\/[^/]+\/$/.test(k));
  const LIST = '/news/';
  if (!POST || !record[LIST] || !pub[POST] || !pub[LIST]) throw new Error('테스트 대상 URL 을 기록·공개 기록에서 찾지 못했다');

  const run = (name, rec, live) => {
    const recFile = join(tmp, `${name}-record.json`);
    writeFileSync(recFile, JSON.stringify(rec, null, 2));
    let liveSrc = join(tmp, `${name}-live.json`);
    if (live === null) liveSrc = join(tmp, 'no-such-file.json');
    else writeFileSync(liveSrc, typeof live === 'string' ? live : JSON.stringify(live));
    const env = { ...process.env, SITEMAP_LASTMOD_LIVE_URL: liveSrc };
    delete env.WORKERS_CI; // 로컬 판정으로
    const r = spawnSync(process.execPath, ['scripts/check-sitemap-lastmod.mjs', '--record', recFile], { env, encoding: 'utf8' });
    return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
  };
  const without = (obj, ...keys) => Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));

  const a = run('a', without(record, POST, LIST), pub);
  eq('a. 기록에 없음 + 공개 기록 같은 지문 → 통과', a.code, 0);
  eq('a. 출력에 이미 배포된 URL 2개', /이미 배포된 URL 2개/.test(a.out), true);

  const b = run('b', without(record, POST), null);
  eq('b. 공개 기록 못 받음 → 실패', b.code, 1);
  eq('b. 실패 사유는 예전과 같다(기록에 없는 URL)', /기록에 없는 URL 1개/.test(b.out), true);

  const c = run('c', without(record, POST), '{"/x/": 1}');
  eq('c. 공개 기록 형식 오류 → 실패', c.code, 1);

  const OLD = 'f'.repeat(64);
  const d = run('d', { ...record, [LIST]: { ...record[LIST], hash: OLD } }, { ...pub, [LIST]: { ...pub[LIST], hash: OLD } });
  eq('d. 글자 바뀜 + 공개 기록도 옛 지문(stamp 잊음) → 실패', d.code, 1);
  eq('d. 실패 사유: 본문 지문이 기록과 다른 URL', /본문 지문이 기록과 다른 URL 1개/.test(d.out), true);

  const e = run('e', without(record, POST), { ...pub, [POST]: { ...pub[POST], date: '2020-01-01' } });
  eq('e. 지문 같고 날짜 다름 → 실패', e.code, 1);
  eq('e. 실패 사유: lastmod 가 공개 기록 날짜와 다름', /lastmod 가 그 날짜와 다른 URL 1개/.test(e.out), true);

  const f = run('f', record, null);
  eq('f. 손대지 않은 기록 → 통과(공개 기록을 받으러 가지 않는다)', f.code, 0);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (failed) {
  console.error(`\n사이트맵 lastmod 공개 기록 예외 테스트 실패 — ${failed}/${total}건.`);
  process.exit(1);
}
console.log(`✓ 사이트맵 lastmod 공개 기록 예외 — ${total}건 통과 (배포된 글자 통과 · 못 받음/형식 오류/stamp 잊음/날짜 다름 실패)`);
