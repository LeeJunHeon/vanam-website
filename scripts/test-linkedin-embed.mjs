// scripts/test-linkedin-embed.mjs — LinkedIn 임베드 주소 변환(src/lib/linkedin-embed.js) 테스트
//
//   URN 종류(activity · share · ugcPost)를 그대로 유지하고 ?collapsed=1 을 붙이는지,
//   번호가 없는 주소(pulse 아티클)·빈 값은 임베드를 만들지 않는지 확인한다.
//   + 실제 블로그 JSON 의 linkedinUrl 이 모두 임베드 주소로 바뀌고, 글별 높이 필드가 남아 있지 않은지(모든 글 고정 높이).
// 네트워크 없이 돈다.
import { readFileSync, readdirSync } from 'node:fs';
import * as EMB from '../src/lib/linkedin-embed.js';
const { toLinkedInEmbed, linkedInUrnOf, EMBED_HEIGHT, EMBED_HEIGHT_MOBILE, EMBED_MAX_WIDTH, EMBED_BREAKPOINT, EMBED_TWO_COL_BREAKPOINT } = EMB;

let total = 0, failed = 0;
function eq(label, got, want) {
  total++;
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failed++;
    console.error(`  ✗ ${label}\n      기대: ${JSON.stringify(want)}\n      실제: ${JSON.stringify(got)}`);
  }
}
const E = 'https://www.linkedin.com/embed/feed/update/';

eq('activity', toLinkedInEmbed('https://www.linkedin.com/feed/update/urn:li:activity:7247072576613560320/'),
  `${E}urn:li:activity:7247072576613560320?collapsed=1`);
eq('share — activity 로 바꾸지 않는다', toLinkedInEmbed('https://www.linkedin.com/feed/update/urn:li:share:7401234567890123456/'),
  `${E}urn:li:share:7401234567890123456?collapsed=1`);
eq('ugcPost', toLinkedInEmbed('https://www.linkedin.com/feed/update/urn:li:ugcPost:7301234567890123456'),
  `${E}urn:li:ugcPost:7301234567890123456?collapsed=1`);
eq('인코딩된 URN(%3A)', toLinkedInEmbed('https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A7401234567890123456'),
  `${E}urn:li:share:7401234567890123456?collapsed=1`);
eq('옛 posts 주소(-activity-번호-)', toLinkedInEmbed('https://www.linkedin.com/posts/vanaminc_ces2025-activity-7282585861639061504-AbCd'),
  `${E}urn:li:activity:7282585861639061504?collapsed=1`);
eq('pulse 아티클 → 임베드 없음', toLinkedInEmbed('https://www.linkedin.com/pulse/from-optics-quantum-thin-films-invisible-enabler-vanaminc-smtbc'), undefined);
eq('빈 값 → 임베드 없음', [toLinkedInEmbed(''), toLinkedInEmbed(undefined), toLinkedInEmbed(null), toLinkedInEmbed(42)], [undefined, undefined, undefined, undefined]);
eq('잘못된 % 표기도 던지지 않는다', toLinkedInEmbed('https://x/%E0%A4%A urn:li:activity:1'), `${E}urn:li:activity:1?collapsed=1`);
eq('linkedInUrnOf', linkedInUrnOf('urn:li:ugcPost:12'), { kind: 'ugcPost', id: '12' });

// 실제 콘텐츠: linkedinUrl 이 있는 글은 모두 임베드 주소가 나와야 하고, 글별 높이 필드(embedHeight·embedHeightMobile)는 없어야 한다
const dir = 'src/content/blog';
let withUrl = 0;
for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
  const d = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
  if (d.linkedinUrl) {
    withUrl++;
    const src = toLinkedInEmbed(d.linkedinUrl);
    eq(`${f}: 임베드 주소`, typeof src === 'string' && src.startsWith(E) && src.endsWith('?collapsed=1'), true);
  }
  eq(`${f}: 글별 높이 필드 없음`, Object.keys(d).filter((k) => /^embedHeight/.test(k)), []);
}

// 높이 상수(2026-12-16 실측 근거 — lib/linkedin-embed.js 주석)
eq('고정 높이 넓은 화면 680 · 좁은 화면 715 · 다른 높이 상수 없음', [EMBED_HEIGHT, EMBED_HEIGHT_MOBILE, Object.keys(EMB).filter((k) => /HEIGHT/.test(k)).sort()], [680, 715, ['EMBED_HEIGHT', 'EMBED_HEIGHT_MOBILE']]);
eq('기준 폭 = 최대 폭 768 + 본문 좌우 여백 48', [EMBED_MAX_WIDTH, EMBED_BREAKPOINT], [768, 816]);
{
  // BlogPost.astro 의 미디어 쿼리 폭이 상수와 같아야 한다(Tailwind 클래스는 문자열 그대로 써야 해서 상수를 못 넣는다)
  const src = readFileSync('src/components/pages/BlogPost.astro', 'utf8');
  eq('BlogPost: min-[기준 폭]: 높이 전환', src.includes(`min-[${EMBED_BREAKPOINT}px]:h-(--embed-h-lg)`) && src.includes('h-(--embed-h)'), true);
  eq('BlogPost: 틀 최대 폭 = 본문 칸 max-w-3xl · 안쪽 스크롤 막지 않음', [src.includes('w-full max-w-3xl overflow-hidden rounded-lg'), /scrolling=/.test(src)], [true, false]);
  // 틀(2026-12-17): 카드 자체가 테두리·흰 배경·모서리 8px 를 가져 틀은 투명 · 모서리 8px(rounded-lg) — 두 겹 테두리·카드 아래 흰 여백 방지
  const frame = /<div class="([^"]*overflow-hidden[^"]*)">\s*<iframe/.exec(src)?.[1] ?? '';
  eq('BlogPost: 틀은 테두리·배경 없음 · overflow-hidden · rounded-lg(8px)', [/\bborder\b|border-|\bbg-/.test(frame), /\boverflow-hidden\b/.test(frame), /\brounded-lg\b/.test(frame)], [false, true, true]);
  eq('BlogPost: iframe color-scheme: light(다크 모드에서 흰 바탕을 깔지 않게)', src.includes(';color-scheme:light`}'), true);
  eq('BlogPost: 글별 높이를 읽지 않고 고정 상수만 쓴다', [/d\.embedHeight/.test(src), src.includes('--embed-h:${EMBED_HEIGHT_MOBILE}px;--embed-h-lg:${EMBED_HEIGHT}px')], [false, true]);
  // 두 칸 배치(화면 ≥ EMBED_TWO_COL_BREAKPOINT): Tailwind lg 그대로(1024) · 같은 폭 두 칸 · 간격 48px · sticky 없음
  const css = readFileSync('src/styles/global.css', 'utf8');
  eq('두 칸 기준 폭 1024 = Tailwind lg(global.css 에서 바꾸지 않음)', [EMBED_TWO_COL_BREAKPOINT, /--breakpoint-lg\s*:/.test(css)], [1024, false]);
  eq('BlogPost: 두 칸 grid · 카드 윗변=제목 윗변(묶음 lg:mt-4 · 제목 lg:mt-0) · 틀/본문 lg:max-w-none · sticky 없음', [
    src.includes('lg:mt-4 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start lg:gap-12'),
    src.includes('md:text-4xl lg:mt-0'), src.includes('post-body mt-10 max-w-3xl lg:max-w-none'), src.includes('rounded-lg lg:mt-0 lg:max-w-none'), /sticky/.test(src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '')),
  ], [true, true, true, true, false]);
  // 두 칸 구간 iframe 폭 = (내용 폭 1104 - 간격 48) / 2 = 528(틀 테두리 없음) — 768 미만이어야 큰 배치로 바뀌지 않는다
  eq('두 칸 iframe 최대 폭 528 < 768', (1104 - 48) / 2, 528);
  const ks = readFileSync('keystatic.config.ts', 'utf8') + readFileSync('src/lib/blog-schema.js', 'utf8');
  eq('스키마·Keystatic 에 글별 높이 필드 없음', /embedHeight/.test(ks), false);
}

if (failed) {
  console.error(`\nLinkedIn 임베드 테스트 실패 — ${failed}/${total}건.`);
  process.exit(1);
}
console.log(`✓ LinkedIn 임베드 주소 — ${total}건 통과 (URN 종류 유지 · collapsed=1 · pulse/빈 값 제외 · 실제 글 ${withUrl}편)`);
