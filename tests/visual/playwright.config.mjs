// 화면 비교 검사 설정 — npm run visual / npm run visual:update 에서만 쓴다.
// verify 체인·Cloudflare 빌드에는 들어가지 않는다(브라우저 다운로드 없음).
import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.VISUAL_PORT || 4517);
process.env.VISUAL_PORT = String(PORT);   // 테스트 워커·서버가 같은 포트를 본다

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  outputDir: './test-results',             // 실패 시 비교 이미지(기대·실제·차이) — .gitignore
  // 기준 스크린샷: tests/visual/__screenshots__/<이름>.png (OS 접미사 없이 — 맥미니 기준)
  snapshotPathTemplate: '{testDir}/__screenshots__/{arg}{ext}',
  fullyParallel: true,
  workers: 4,
  retries: 0,
  forbidOnly: true,
  reporter: [['list'], ['html', { outputFolder: './report', open: 'never' }]],
  timeout: 60_000,
  expect: {
    toHaveScreenshot: {
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
      stylePath: './screenshot.css',
      maxDiffPixels: 0,                    // 한 픽셀이라도 다르면 실패
    },
  },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    browserName: 'chromium',
    reducedMotion: 'reduce',               // 사이트 CSS·스크립트가 등장 효과·히어로 영상을 끈다(포스터만)
    serviceWorkers: 'block',
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    deviceScaleFactor: 1,
  },
  webServer: {
    command: 'node tests/visual/server.mjs',
    cwd: '../..',
    url: `http://127.0.0.1:${PORT}/robots.txt`,
    reuseExistingServer: false,            // 이미 누가 쓰는 포트면 실패한다(남의 서버를 잡지 않는다)
    timeout: 120_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 8_000 },   // server.mjs 가 임시 DB 폴더를 지우고 끝나게
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
