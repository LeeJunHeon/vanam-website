// scripts/test-linkedin-embed.mjs — LinkedIn 임베드 주소 변환(src/lib/linkedin-embed.js) 테스트
//
//   URN 종류(activity · share · ugcPost)를 그대로 유지하고 ?collapsed=1 을 붙이는지,
//   번호가 없는 주소(pulse 아티클)·빈 값은 임베드를 만들지 않는지 확인한다.
//   + 실제 블로그 JSON 의 linkedinUrl 이 모두 임베드 주소로 바뀌고, (손으로 넣은) embedHeight·embedHeightMobile 이 범위 안인지.
// 네트워크 없이 돈다.
import { readFileSync, readdirSync } from 'node:fs';
import * as EMB from '../src/lib/linkedin-embed.js';
const { toLinkedInEmbed, linkedInUrnOf, EMBED_DEFAULT_HEIGHT, EMBED_DEFAULT_HEIGHT_MOBILE, EMBED_MAX_WIDTH, EMBED_BREAKPOINT } = EMB;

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

// 실제 콘텐츠: linkedinUrl 이 있는 글은 모두 임베드 주소가 나와야 하고, embedHeight 는 300~2000 · embedHeightMobile 은 300~2400 정수
const dir = 'src/content/blog';
let withUrl = 0;
for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
  const d = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
  if (d.linkedinUrl) {
    withUrl++;
    const src = toLinkedInEmbed(d.linkedinUrl);
    eq(`${f}: 임베드 주소`, typeof src === 'string' && src.startsWith(E) && src.endsWith('?collapsed=1'), true);
  }
  // 높이는 모든 글 고정값 — 손으로 조정한 글만 값이 있다(범위만 확인)
  if (d.embedHeight !== undefined) eq(`${f}: embedHeight 범위`, Number.isInteger(d.embedHeight) && d.embedHeight >= 300 && d.embedHeight <= 2000, true);
  if (d.embedHeightMobile !== undefined) eq(`${f}: embedHeightMobile 범위`, Number.isInteger(d.embedHeightMobile) && d.embedHeightMobile >= 300 && d.embedHeightMobile <= 2400, true);
}

// 높이 상수(2026-12-16 실측 근거 — lib/linkedin-embed.js 주석)
eq('고정 높이 데스크톱 721 · 모바일 715 · 리포스트 전용 값 없음', [EMBED_DEFAULT_HEIGHT, EMBED_DEFAULT_HEIGHT_MOBILE, 'EMBED_REPOST_HEIGHT' in EMB], [721, 715, false]);
eq('기준 폭 = 최대 폭 768 + 본문 좌우 여백 48', [EMBED_MAX_WIDTH, EMBED_BREAKPOINT], [768, 816]);
{
  // BlogPost.astro 의 미디어 쿼리 폭이 상수와 같아야 한다(Tailwind 클래스는 문자열 그대로 써야 해서 상수를 못 넣는다)
  const src = readFileSync('src/components/pages/BlogPost.astro', 'utf8');
  eq('BlogPost: min-[기준 폭]: 높이 전환', src.includes(`min-[${EMBED_BREAKPOINT}px]:h-(--embed-h-lg)`) && src.includes('h-(--embed-h)'), true);
  eq('BlogPost: 틀 최대 폭 = 본문 칸 max-w-3xl · 안쪽 스크롤 막지 않음', [src.includes('w-full max-w-3xl overflow-hidden rounded-2xl'), /scrolling=/.test(src)], [true, false]);
}

if (failed) {
  console.error(`\nLinkedIn 임베드 테스트 실패 — ${failed}/${total}건.`);
  process.exit(1);
}
console.log(`✓ LinkedIn 임베드 주소 — ${total}건 통과 (URN 종류 유지 · collapsed=1 · pulse/빈 값 제외 · 실제 글 ${withUrl}편)`);
