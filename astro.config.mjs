// @ts-check
import { rmSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import { buildTmRows, TM_MIN_ROWS } from './src/lib/linkedin-tm.js';

import tailwindcss from '@tailwindcss/vite';

import sitemap from '@astrojs/sitemap';
import react from '@astrojs/react';
import keystatic from '@keystatic/astro';
import cloudflare from '@astrojs/cloudflare';

import { isNoindexPath } from './src/lib/seo-noindex';
import { chatModeAtBuild } from './src/lib/chat-mode.js';
import { mailModeAtBuild } from './src/lib/mail-mode.js';
import { turnstileSitekeyAtBuild, TURNSTILE_SITEKEY_TEST } from './src/lib/turnstile-key.js';

// 구글챗 알림은 "어디서 만든 빌드인가"로 켜고 끈다 (src/lib/chat-mode.js).
// Cloudflare Workers Builds 의 main 빌드만 켜짐, 맥미니·로컬·기타 빌드는 코드에서 차단.
const CHAT_MODE = chatModeAtBuild(process.env);
console.log(CHAT_MODE === 'CHAT_MODE_ON' ? '구글챗 알림: 켜짐(Cloudflare main 빌드)' : '구글챗 알림: 꺼짐(로컬·기타 빌드)');

// 고객 메일(접수 확인 메일)도 같은 방식 (src/lib/mail-mode.js).
// Cloudflare main 빌드만 고객 주소로 발송, 그 밖의 빌드는 회사 주소(@vanam.co.kr)로만 — 코드에서 막는다.
const MAIL_MODE = mailModeAtBuild(process.env);
console.log(MAIL_MODE.endsWith('_LIVE') ? '고객 메일: 운영(고객 주소로 발송)' : '고객 메일: 테스트(@vanam.co.kr 주소로만)');

// Turnstile 사이트 키도 빌드가 정한다 (src/lib/turnstile-key.js).
// npm run local(VANAM_LOCAL_TURNSTILE=test)만 로컬 테스트 키, 그 외는 운영 키. Cloudflare 빌드에 설정이 있으면 멈춘다.
const TURNSTILE_SITEKEY = turnstileSitekeyAtBuild(process.env);
console.log(TURNSTILE_SITEKEY === TURNSTILE_SITEKEY_TEST ? 'Turnstile: 로컬 테스트 키' : 'Turnstile: 운영 키');

// dev 서버는 순수 Node로 돌리고, Cloudflare 어댑터는 빌드(astro build)에만 적용한다.
// (dev 에서 workerd 를 쓰면 React 가 CJS 로 로드되며 깨진다)
const isBuild = process.argv.includes('build');

// dev 서버는 순수 Node로 돌기 때문에 workerd 내장 모듈인 'cloudflare:workers'가 없다.
// 배포(workerd)에서는 진짜 모듈이 쓰이고, dev에서는 이 shim이 쓰인다(.env 의 비밀값 7개만 넘긴다. 빌드에는 들어가지 않는다).
// (Astro 6부터 Astro.locals.runtime.env 가 제거되어, 환경변수는 이 모듈에서 읽어야 한다)
const cloudflareWorkersDevShim = {
  name: 'vanam:cloudflare-workers-dev-shim',
  resolveId(id) {
    if (id === 'cloudflare:workers') return '\0vanam-cf-workers-shim';
  },
  load(id) {
    if (id === '\0vanam-cf-workers-shim') {
      const keys = ['ADMIN_PASSWORD', 'SESSION_SECRET', 'TURNSTILE_SECRET', 'PAYPAL_CLIENT_ID', 'PAYPAL_SECRET', 'PAYPAL_ENV', 'PAYPAL_WEBHOOK_ID'];
      return `const e = import.meta.env; export const env = { ${keys.map((k) => `${k}: e.${k}`).join(', ')} };`;
    }
  },
};

// ── 기존 블로그 글 최소 목록 (LinkedIn 자동 게시용, 12-16) ─────────────────
// api/linkedin/ingest 가 "이미 블로그에 있는 글인가"(번호·작성 시각)와 제목·slug 중복을 판정할 때 쓴다.
// 빌드 때 src/content/blog/*.json 에서 slug·title·title_ko·url·linkedinUrl 만 뽑아 Worker 번들에 넣는다 — 본문은 넣지 않는다.
// (getCollection 으로 읽으면 요청마다 전체 콘텐츠를 풀어야 해 CPU 10ms 한도에 부담이다)
const BLOG_INDEX_ID = 'virtual:vanam-blog-index';
const blogIndexModule = {
  name: 'vanam:blog-index',
  resolveId(id) {
    if (id === BLOG_INDEX_ID) return '\0' + BLOG_INDEX_ID;
  },
  load(id) {
    if (id !== '\0' + BLOG_INDEX_ID) return;
    const dir = new URL('./src/content/blog/', import.meta.url);
    const rows = readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
      const file = new URL(f, dir);
      this.addWatchFile(fileURLToPath(file));
      const d = JSON.parse(readFileSync(file, 'utf8'));
      const s = (v) => (typeof v === 'string' ? v : '');
      return { slug: f.slice(0, -5), title: s(d.title), title_ko: s(d.title_ko), url: s(d.url), linkedinUrl: s(d.linkedinUrl) };
    });
    return `export default ${JSON.stringify(rows)};`;
  },
};

// ── 번역 메모리 (LinkedIn 자동 게시 AI 번역 예시, 12-17) ───────────────────
// api/linkedin/ingest 가 새 글과 가장 비슷한 기존 글의 원문·번역 쌍을 AI 에 예시로 줄 때 쓴다(lib/linkedin-tm.js).
// 빌드 때 src/content/blog/*.json 에서 body·body_ko 가 모두 있고 서로 다른 글만 골라, 본문과 미리 토큰화한 결과를 번들에 넣는다
// (요청당 CPU 10ms — 요청 때는 새 글만 토큰화한다). 위 최소 목록(virtual:vanam-blog-index)은 그대로 두고 따로 둔다.
const TM_ID = 'virtual:vanam-translation-memory';
const translationMemoryModule = {
  name: 'vanam:translation-memory',
  resolveId(id) {
    if (id === TM_ID) return '\0' + TM_ID;
  },
  load(id) {
    if (id !== '\0' + TM_ID) return;
    const dir = new URL('./src/content/blog/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
      const file = new URL(f, dir);
      this.addWatchFile(fileURLToPath(file));
      return { slug: f.slice(0, -5), data: JSON.parse(readFileSync(file, 'utf8')) };
    });
    const rows = buildTmRows(files);
    // 예시가 조용히 사라지면(경로 변경·판정 어긋남) AI 가 문체 표본 1편만 보고 번역한다 — 빌드에서 바로 알린다
    if (rows.length < TM_MIN_ROWS) throw new Error(`번역 메모리 ${rows.length}편 — ${TM_MIN_ROWS}편 미만(src/content/blog 경로·lib/linkedin-tm.js isTmEligible 확인)`);
    return `export default ${JSON.stringify(rows)};`;
  },
};

// ── 빌드 시작 시 콘텐츠 레이어 캐시 삭제 (지뢰 ㊶ 의 근본 대책) ─────────────
// Astro 는 콘텐츠 컬렉션을 node_modules/.astro/data-store.json 에 캐시하는데,
// 이 캐시는 **삭제된 항목을 지워주지 않는다.** 그래서 글을 지워도 다음 빌드에서
// 유령 페이지가 그대로 생성된다.
//
// 지금까지는 맥미니에서 빌드 전에 손으로 지워서 넘겼지만, Cloudflare 빌드 서버는
// node_modules 를 캐시해 재사용하므로 그쪽 유령은 아무도 못 지웠다.
// 실제로 0156 에서 지운 블로그 샘플이 /blog/selectusa-2026 로 라이브에 계속 살아 있었다
// (소스에는 없고 Keystatic 에도 없는데 화면에는 보이는 상태).
//
// → 빌드에서는 누가 어떻게 실행하든 항상 이 캐시를 지우고 시작한다. dev 는 건드리지 않는다.
const clearContentLayerCache = {
  name: 'vanam:clear-content-layer-cache',
  hooks: {
    'astro:config:setup': ({ command, logger }) => {
      if (command !== 'build') return;
      rmSync(new URL('./node_modules/.astro/data-store.json', import.meta.url), { force: true });
      logger.info('콘텐츠 레이어 캐시 삭제 — 삭제된 콘텐츠가 유령 페이지로 남는 것 방지');
    },
  },
};

// ── 사이트맵 lastmod (GEO 3단계) ─────────────────────────────────────────
// 여기서는 lastmod 를 넣지 않는다. astro build 는 lastmod 없는 사이트맵을 만들고,
// npm run build 가 이어서 실행하는 scripts/sitemap-lastmod.mjs 가 "본문 글자가 실제로 바뀐 날"을
// 기록 파일(src/data/sitemap-lastmod.json)에서 읽어 모든 URL 에 넣는다. 날짜 출처는 그 스크립트 하나다.
//   ⚠️ 빌드 시각을 lastmod 로 넣으면 안 된다 — 내용이 그대로인데 매 배포마다 "갱신됨"이라고
//      알리는 꼴이라, 크롤러가 곧 lastmod 를 신뢰하지 않게 된다.
// 블로그 목록(/blog/, /ko/blog/)은 canonical 이 /news/·/ko/news/ 를 가리킨다.
// canonical 이 다른 곳을 향하는 URL 을 사이트맵에 올리면 크롤러에게 상충 신호를 준다.
const BLOG_INDEX_RE = /^\/(?:ko\/)?blog\/?$/;

// https://astro.build/config
export default defineConfig({
  site: 'https://vanam.co.kr',

  // Astro 7 부터 기본값이 'jsx'(인라인 요소 사이 공백 제거)로 바뀌었다. Astro 6 과 같은 결과를 내도록 true 로 고정.
  compressHTML: true,

  // Cloudflare 어댑터: 일반 페이지는 전부 정적으로 미리 생성되고,
  // 주문·문의·관리자·Keystatic UI 만 서버(워커)에서 동작한다.
  adapter: isBuild
    ? cloudflare({
        // 이미지는 기존처럼 빌드 시점에 webp로 최적화 (Cloudflare 유료 이미지 리사이징 불필요)
        imageService: 'compile',
        // 원격 바인딩 끔(12-16): wrangler.jsonc 에 Workers AI 바인딩(로컬 구현이 없는 원격 전용)이 생기자
        //   빌드의 프리렌더 단계가 원격 프록시 세션을 열려다 CLOUDFLARE_API_TOKEN 이 없어 실패했다.
        //   빌드·미리보기에서 원격 연결만 끄는 옵션이다 — 배포된 Worker 의 env.AI 바인딩(dist/server/wrangler.json)은 그대로다.
        remoteBindings: false,
      })
    : undefined,

  // i18n: 기본 영문(접두사 없음), 한글은 /ko 접두사
  i18n: {
    locales: ['en', 'ko'],
    defaultLocale: 'en',
    routing: { prefixDefaultLocale: false },
  },

  vite: {
    // ⚠️ basicSsl(자체서명 HTTPS)은 제거했다.
    //   원래는 사내망 편집자가 https://192.168.0.132:4321/keystatic 으로 들어오게 하려던 것이었다
    //   (Keystatic 이 쓰는 crypto.subtle 은 보안 컨텍스트 전용이라 http://192.168.0.132 로는 안 된다).
    //   이제 편집자는 배포된 사이트의 /keystatic 을 쓰므로 그 목적이 사라졌고,
    //   오히려 Keystatic Cloud 의 로컬 허용 주소가 http://127.0.0.1 이라 HTTPS 면 인증이 안 맞는다.
    //   localhost/127.0.0.1 은 HTTP 여도 보안 컨텍스트라 crypto.subtle 이 그대로 동작한다.
    plugins: isBuild ? [tailwindcss(), blogIndexModule, translationMemoryModule] : [tailwindcss(), blogIndexModule, translationMemoryModule, cloudflareWorkersDevShim],
    // src/lib/chat-send.ts 가 읽는 빌드 표식. scripts/check-chat-guard.mjs 가 번들에서 확인한다.
    define: {
      __VANAM_CHAT_MODE__: JSON.stringify(CHAT_MODE),
      // src/lib/mail-send.ts 가 읽는 빌드 표식. scripts/check-mail-guard.mjs 가 번들에서 확인한다.
      __VANAM_MAIL_MODE__: JSON.stringify(MAIL_MODE),
      // QuoteForm·Contact·Checkout 의 data-sitekey. scripts/check-turnstile-key.mjs 가 산출물에서 확인한다.
      __VANAM_TURNSTILE_SITEKEY__: JSON.stringify(TURNSTILE_SITEKEY),
    },
  },

  integrations: [
    clearContentLayerCache,  // ⚠️ 항상 맨 앞 — 콘텐츠를 읽기 전에 캐시를 지워야 한다
    react(),      // Keystatic 관리자 UI가 React 기반
    keystatic(),  // /keystatic 관리자 + /api/keystatic 라우트 주입
    sitemap({
      // 장바구니·결제·완료·조회·관리자처럼 검색에 나올 이유가 없는 페이지는 사이트맵에서 뺀다.
      // 목록·판별은 src/lib/seo-noindex.ts 한 곳에서 관리 (BaseLayout 의 noindex 메타와 동일 출처).
      filter: (page) => {
        const p = new URL(page).pathname;
        if (isNoindexPath(p)) return false;
        if (BLOG_INDEX_RE.test(p)) return false;   // 0911: canonical 이 /news/ 인 목록 페이지
        return true;
      },
      // lastmod 는 여기서 넣지 않는다 — 빌드 뒤 scripts/sitemap-lastmod.mjs 가 넣는다(위 주석).
      i18n: {
        defaultLocale: 'en',
        locales: { en: 'en', ko: 'ko' },
      },
    }),
  ],
});
