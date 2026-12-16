// 화면 비교 검사 — 주요 페이지의 첫 화면(viewport)을 기준 스크린샷과 비교한다.
//
//   npm run visual         기준과 비교 (빌드 → 검사 서버 → 비교)
//   npm run visual:update  기준 스크린샷 갱신 (의도한 디자인 변경일 때만 — 갱신된 PNG 를 같이 커밋)
//
// 조합: 페이지 6 × 언어 2(영어·한국어) × 화면 2(데스크톱 1440×900·모바일 390×844) × 밝기 2(라이트·다크) = 48장
//
// 안전: 127.0.0.1 검사 서버 밖으로 나가는 요청은 전부 막는다(Google Chat·메일·PayPal·Turnstile·폰트 CDN 등).
//       검사 서버에도 GET/HEAD 외 요청(폼 제출 등)은 보내지 않는다.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const PORT = process.env.VISUAL_PORT || '4517';

const PAGES = [
  ['home', '/'],
  ['thin-film', '/product/thin-film/'],
  ['contact', '/contact/'],
  ['faq', '/faq/'],
  ['materials', '/materials/'],
  ['m44', '/materials/m44/'],
];
const LOCALES = [['en', ''], ['ko', '/ko']];
const VIEWPORTS = [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]];
const THEMES = ['light', 'dark'];

// 운영 페이지는 Pretendard 를 jsdelivr CDN 에서 받는다. 검사에서는 같은 CSS 주소를 가로채
// 저장소에 둔 로컬 Pretendard(가변 글꼴, OFL)로 바꿔 준다 → 외부 요청 없이 매번 같은 글꼴.
const FONT_FILE = readFileSync(fileURLToPath(new URL('./fonts/PretendardVariable.woff2', import.meta.url)));
const FONT_URL = 'https://cdn.jsdelivr.net/__vanam-visual__/PretendardVariable.woff2';   // CSP font-src 허용 호스트
const FONT_CSS = `@font-face{font-family:'Pretendard';font-style:normal;font-weight:45 920;font-display:block;` +
  `src:url(${FONT_URL}) format('woff2-variations'),url(${FONT_URL}) format('woff2');}`;
const PRETENDARD_CSS_RE = /^https:\/\/cdn\.jsdelivr\.net\/gh\/orioncactus\/pretendard@[^/]+\/dist\/web\/.*\.css$/;

// 매번 바뀔 수 있는 값 — 촬영 때 가린다(분홍 상자).
//   [data-krw] : 원화 가격을 환율(/api/paypal/config·localStorage)로 달러 환산해 다시 쓰는 칸
const MASKS = ['[data-krw]'];

/** 외부 요청 차단 + 폰트 대체. 차단한 주소는 blocked 에 모은다(디버깅용). */
async function guardNetwork(page, blocked) {
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url === FONT_URL) return route.fulfill({ status: 200, contentType: 'font/woff2', body: FONT_FILE });
    if (PRETENDARD_CSS_RE.test(url)) return route.fulfill({ status: 200, contentType: 'text/css', body: FONT_CSS });
    let u;
    try { u = new URL(url); } catch { return route.abort('blockedbyclient'); }
    const local = u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.port === PORT;
    if (local && (req.method() === 'GET' || req.method() === 'HEAD')) return route.continue();
    blocked.push(`${req.method()} ${u.origin}${u.pathname}`);
    return route.abort('blockedbyclient');
  });
}

for (const [name, path] of PAGES) {
  for (const [lang, prefix] of LOCALES) {
    for (const [vpName, viewport] of VIEWPORTS) {
      for (const theme of THEMES) {
        const id = `${name}-${lang}-${vpName}-${theme}`;
        test(id, async ({ page }) => {
          const blocked = [];
          await page.setViewportSize(viewport);
          await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
          // 사이트의 다크 모드 전환과 같은 방식: localStorage 'vanam-theme' → <head> 스크립트가 html[data-theme] 를 정한다.
          // 첫 진입 SNS 안내(1.9초 펼침)는 세션에 본 적 있다고 적어 꺼 둔다.
          await page.addInitScript((t) => {
            try {
              localStorage.setItem('vanam-theme', t);
              localStorage.removeItem('vanam_fx_rate');
              sessionStorage.setItem('vanam-sns-hinted', '1');
            } catch { /* 저장소 없음 */ }
          }, theme);
          await guardNetwork(page, blocked);

          const res = await page.goto(prefix + path, { waitUntil: 'load' });
          expect(res?.status(), `${prefix + path} 응답`).toBe(200);
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

          // 글꼴: Pretendard(로컬)가 실제로 적용되고 모든 글꼴 로딩이 끝난 뒤 찍는다.
          await page.waitForFunction(() => {
            const fonts = [...document.fonts];
            return document.fonts.status === 'loaded' &&
              fonts.some((f) => f.family.replace(/["']/g, '') === 'Pretendard' && f.status === 'loaded');
          }, null, { timeout: 15_000 });
          // 첫 화면 안에 걸친 이미지(lazy 포함)가 다 받아지고 디코딩될 때까지
          await page.waitForLoadState('networkidle');
          await page.waitForFunction(() => [...document.images].every((i) => {
            const r = i.getBoundingClientRect();
            const inView = r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
            return !inView || i.complete;
          }));
          await page.evaluate(() => Promise.all([...document.images].filter((i) => i.complete && i.naturalWidth)
            .map((i) => i.decode().catch(() => {}))));

          await expect(page).toHaveScreenshot(`${id}.png`, {
            fullPage: false,
            mask: MASKS.map((s) => page.locator(s)),
          });
          if (blocked.length) test.info().annotations.push({ type: 'blocked', description: [...new Set(blocked)].join(', ') });
        });
      }
    }
  }
}
