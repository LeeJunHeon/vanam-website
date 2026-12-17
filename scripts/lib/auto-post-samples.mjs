// scripts/lib/auto-post-samples.mjs — 자동 게시(api/linkedin/ingest)가 커밋할 수 있는 글 표본을 실제 수신 코드로 만든다.
//
// 왜: 2026-12-17 자동 게시 커밋(2dc5007) 뒤 Cloudflare 빌드(npm run build && npm run verify)가 실패했다 — verify 의 일부가
//   "블로그 글은 사람이 검수·stamp 한 커밋으로만 늘어난다"고 가정했다. 자동 게시가 만들 수 있는 글의 모양을 손으로 적지 않고,
//   실제 ingest.ts(scripts/lib/ingest-harness.mjs 로 묶음)에 LinkedIn 글을 넣어 GitHub 에 올라갈 JSON 을 그대로 받는다.
//
// 표본(요청 5번 · 요청마다 최대 3편 · 요청 사이에 배포가 없다 — 빌드 때 글 목록은 처음 것 그대로, D1 기록만 쌓인다):
//   ① md-html      마크다운·HTML 처럼 보이는 글자(**, #, -, >, `, |, <b>, <script>, <3, &, javascript: 링크)
//   ② untranslated 번역 실패 → 번역 칸에 영어 원문(body = body_ko, 둘 다 영어)
//   ③ terms        박막 용어만 어긋남 → AI 번역(얇은 필름) 그대로 게시
//   ④ numbers      한국어 원문 · 숫자 불일치 → EN 칸에 한국어 원문(둘 다 한국어)
//   ⑤ repost       원문 없는 리포스트(표준 제목·본문)
//   ⑥ repost-same  같은 날 리포스트 하나 더(표준 제목이 겹친다 → 구분어)
//   ⑦ long-title   AI 제목이 아주 김(100자에서 자름)
//   ⑧ dup-title    앞 요청 글(①)과 같은 AI 제목 — 아직 배포 전이라 빌드 때 목록에는 없고 D1 에만 있다
//   ⑨ short        아주 짧은 글
//   ⑩ rare-chars   한국어 원문 · 드문 문자(폭 없는 공백·방향 표시·줄 구분자·ZWJ 이모지·결합 문자·전각·엔티티 모양)
//   ⑪ ko-untranslated 한국어 원문 · 번역 실패 → 둘 다 한국어
//   ⑫ title-max-ko 제목·본문이 아주 긴 한국어 원문
//   ⑭ site-links 슬래시 없는 사이트 주소(절대·www·앵커) — check-internal-links · check-seo-markup ③ 이 보는 링크
//   ⑬ same-long-title EN·KO 제목이 똑같은 긴 고유명사 제목(+ "| VanaM") — 접미사가 빠지는 길이라 두 페이지 <title> 이 같아질 수 있다
import { loadIngest, fakeD1, post, embedHtml, aiGood, idAt } from './ingest-harness.mjs';
import { buildTmRows } from '../../src/lib/linkedin-tm.js';

/** 표본 글 정의 — at: 작성 시각(기준 시각 이후 · 기존 글과 ±3초 안 겹침) · text: LinkedIn 원문 · ai(시도 번호) → [제목 EN, 제목 KO, 번역] */
const LONG_EN = 'An Extraordinarily Long Headline About VanaM Thin Film Semiconductor Research And Manufacturing Partnerships Across Three Continents In 2026';
export const SAMPLE_DEFS = [
  [ // 요청 1
    { kind: 'md-html', at: '2026-12-16T01:11:11.111Z',
      text: '**Big news** — VanaM <b>bold</b> & R&D <3 at booth 12!\n# Not a heading\n- item one\n> quoted line\n`code` and [click](javascript:alert(1)) and <script>alert(1)</script> | a | b |\nhttps://vanam.co.kr/ko/\n#VanaM #ThinFilms',
      ai: () => ['Big News From VanaM at Booth 12', '12번 부스의 반암 소식', '**큰 소식** — VanaM <b>굵게</b> & R&D <3, 12번 부스에서 만나요!\n# 제목 아님\n- 항목 하나\n> 인용한 줄\n`code` 그리고 [클릭](javascript:alert(1)) 그리고 <script>alert(1)</script> | a | b |\nhttps://vanam.co.kr/ko/\n#VanaM #ThinFilms'] },
    { kind: 'untranslated', at: '2026-12-16T01:22:22.222Z',
      text: 'We are heading to Photonics North 2027 in Ottawa. Visit our team at booth 405 to talk about coatings!',
      ai: () => ['Heading to Photonics North 2027', '포토닉스 노스 2027 참가', 'We are heading to Photonics North 2027 in Ottawa. Visit our team at booth 405 to talk about coatings!'] },
    { kind: 'terms', at: '2026-12-16T01:33:33.333Z',
      text: 'Our specialty thin films are now shipping worldwide. Order thin-film stacks online today.',
      ai: () => ['Specialty Coatings Now Shipping Worldwide', '특수 코팅 전 세계 배송', '저희의 특수 얇은 필름이 이제 전 세계로 배송됩니다. 오늘 온라인으로 얇은 필름 스택을 주문해 보세요.'] },
  ],
  [ // 요청 2
    { kind: 'numbers', at: '2026-12-16T02:11:11.111Z',
      text: '반암이 2027년 3월 SEMICON Korea 2027 B-101 부스에 참가합니다. 많은 관심 부탁드립니다!',
      ai: () => ['VanaM at SEMICON Korea 2027', 'SEMICON Korea 2027 참가', 'VanaM will join SEMICON Korea 2026 at booth B-102 in March. We look forward to your interest!'] },
    { kind: 'repost', at: '2026-12-16T02:22:22.222Z', text: '', ai: null },
    { kind: 'repost-same', at: '2026-12-16T02:33:33.333Z', text: '', ai: null },
  ],
  [ // 요청 3
    { kind: 'long-title', at: '2026-12-16T03:11:11.111Z',
      text: 'We signed a research agreement with partners in Korea, Germany and the United States.',
      ai: () => [`${LONG_EN} ${LONG_EN}`, `${'반암 박막 반도체 연구와 생산 협력 '.repeat(8)}`.trim(), '저희는 한국, 독일, 미국의 파트너들과 연구 협약을 맺었습니다.'] },
    { kind: 'dup-title', at: '2026-12-16T03:22:22.222Z',
      text: 'Another update from our booth: thanks to everyone who visited booth 12 today.',
      ai: () => ['Big News From VanaM at Booth 12', '12번 부스의 반암 소식', '부스에서 전하는 또 다른 소식입니다. 오늘 12번 부스를 찾아 주신 모든 분께 감사드립니다.'] },
    { kind: 'short', at: '2026-12-16T03:33:33.333Z',
      text: 'Thanks! 🙏',
      ai: () => ['Thanks From VanaM', '반암의 감사 인사', '감사합니다! 🙏'] },
  ],
  [ // 요청 4
    { kind: 'rare-chars', at: '2026-12-16T04:11:11.111Z',
      text: '반암​팀이 ‏전시회 에서 👨‍👩‍👧 가족 같은 동료들과 é ＜전각＞ &amp; &lt;script&gt; 박막 기술을 소개했습니다 — “감사합니다” ‘정말로’ ½ № ™',
      ai: () => ['VanaM Team Shares Thin-Film Tech', '반암 팀의 박막 기술 소개', 'The VanaM​ team ‏introduced  its thin-film technology with 👨‍👩‍👧 family-like colleagues é ＜fullwidth＞ &amp; &lt;script&gt; — “thank you” ‘truly’ ½ № ™'] },
    { kind: 'ko-untranslated', at: '2026-12-16T04:22:22.222Z',
      text: '반암 연구소에서 새 증착 장비 시운전을 마쳤습니다. 앞으로 더 좋은 품질로 보답하겠습니다.',
      ai: () => ['New Deposition Tool Commissioned', '새 증착 장비 시운전', '반암 연구소에서 새 증착 장비 시운전을 마쳤습니다. 앞으로 더 좋은 품질로 보답하겠습니다.'] },
    { kind: 'title-max-ko', at: '2026-12-16T04:33:33.333Z',
      text: `${'반암은 연구자와 엔지니어를 위해 맞춤 박막을 만들고 전 세계로 보냅니다. '.repeat(30)}#반암 #박막`,
      ai: () => ['Custom Thin Films for Researchers Worldwide', '전 세계 연구자를 위한 맞춤 박막', `${'VanaM makes custom thin films for researchers and engineers and ships them worldwide. '.repeat(30)}#반암 #박막`] },
  ],
  [ // 요청 5
    { kind: 'same-long-title', at: '2026-12-16T05:11:11.111Z',
      text: 'Thank you SPIE Photonics West 2027 and Moscone Center San Francisco for a great week!',
      ai: () => ['SPIE Photonics West 2027 at Moscone Center San Francisco | VanaM', 'SPIE Photonics West 2027 at Moscone Center San Francisco | VanaM', 'SPIE Photonics West 2027와 샌프란시스코 Moscone Center에 감사드립니다. 멋진 한 주였습니다!'] },
    { kind: 'site-links', at: '2026-12-16T05:22:22.222Z',
      text: 'Our thin film technology page is live: https://vanam.co.kr/technology and our launch story https://vanam.co.kr/blog/new-vanam-website-launch. Questions? https://www.vanam.co.kr/contact#inquiry',
      ai: () => ['Thin Film Technology Page Now Live', '박막 기술 페이지 공개', '박막 기술 페이지를 공개했습니다: https://vanam.co.kr/technology 출시 소식은 https://vanam.co.kr/blog/new-vanam-website-launch 에서 보세요. 문의: https://www.vanam.co.kr/contact#inquiry'] },
  ],
];

/**
 * 표본 글을 만든다 — 실제 ingest.ts 를 돌려 GitHub 가짜에 올라간 JSON 을 모은다.
 * @param {{ blogFiles: { slug: string, data: Record<string, unknown> }[] }} p 지금 저장소의 블로그 글(빌드 때 목록·번역 메모리의 입력)
 * @returns {Promise<{ files: { kind: string, slug: string, path: string, content: string, data: Record<string, any> }[], problems: string[], responses: any[] }>}
 */
/**
 * 표본 자신의 LinkedIn 번호를 가진 글을 뺀 목록 — 표본 글이 이미 들어 있는 저장소(--write 로 꺼내 넣은 시험 사본)에서도
 * 같은 표본이 나오게(그대로 두면 표본이 "이미 게시된 글"로 잡힌다).
 * @param {{ slug: string, data: Record<string, any> }[]} files
 */
export function withoutSamples(files) {
  const ids = SAMPLE_DEFS.flat().map((g) => idAt(g.at));
  const s = (v) => (typeof v === 'string' ? v : '');
  return files.filter(({ data }) => !ids.some((id) => s(data.url).includes(id) || s(data.linkedinUrl).includes(id)));
}

export async function generateAutoPostSamples({ blogFiles: allFiles }) {
  const s = (v) => (typeof v === 'string' ? v : '');
  const blogFiles = withoutSamples(allFiles);
  const blogRows = blogFiles.map(({ slug, data }) => ({ slug, title: s(data.title), title_ko: s(data.title_ko), url: s(data.url), linkedinUrl: s(data.linkedinUrl) }));
  const { run } = await loadIngest({ blogRows, tmRows: buildTmRows(blogFiles) });
  const d = fakeD1(); // 요청 사이에 이어지는 D1 — 배포 전 다음 요청은 빌드 때 목록에 없는 글을 D1 기록으로만 안다
  const files = []; const problems = []; const responses = [];
  for (const group of SAMPLE_DEFS) {
    const byText = new Map(group.map((g) => [g.text, g]));
    const r = await run({
      d,
      body: group.map((g) => post(g.at, g.text)),
      embed: (u) => ({ status: 200, html: embedHtml(group.find((g) => u.includes(post(g.at, '').id))?.text ?? '') }),
      ai: (i, input) => {
        const src = typeof input?.input === 'string' ? input.input : input?.messages?.[1]?.content;
        const g = byText.get(src) ?? group.find((x) => x.text.trim() === String(src ?? '').trim());
        if (!g?.ai) return new Error('sample: unknown source');
        return aiGood(...g.ai(i))();
      },
    });
    responses.push(r.out);
    const kinds = group.map((g) => g.kind);
    const got = (r.out?.processed ?? []).filter((p) => p.status === 'published');
    if (r.status !== 200 || got.length !== group.length) problems.push(`요청(${kinds.join(', ')}): 게시 ${got.length}/${group.length} — ${JSON.stringify(r.out?.errors ?? r.out)}`);
    const tree = r.state.ghCalls.find((c) => c.m === 'POST' && c.path === '/git/trees')?.b?.tree ?? [];
    for (const t of tree) {
      const content = r.state.blobs.get(t.sha);
      const slug = t.path.replace(/^src\/content\/blog\//, '').replace(/\.json$/, '');
      const i = got.findIndex((p) => p.slug === slug);
      const kind = i >= 0 ? group.find((g) => post(g.at, '').id === got[i].urn)?.kind ?? '?' : '?';
      files.push({ kind, slug, path: t.path, content, data: JSON.parse(content) });
    }
  }
  return { files, problems, responses };
}
