# 화면 비교 검사 (Playwright)

맥미니 전용. verify 체인·Cloudflare 빌드에는 들어가지 않는다.

| 명령 | 하는 일 |
|---|---|
| `npm run visual` | 빌드 → 검사 서버(127.0.0.1:4517) → 기준 스크린샷과 비교 |
| `npm run visual:update` | 빌드 → 기준 스크린샷 다시 찍기 |

## 디자인을 바꿀 때

1. 바꾼 뒤 `npm run visual`.
2. 실패하면 `tests/visual/test-results/<이름>/` 의 `-expected`·`-actual`·`-diff` 이미지
   (또는 `npx playwright show-report tests/visual/report`)로 무엇이 달라졌는지 본다.
3. 의도한 변경이면 `npm run visual:update` → 바뀐 `__screenshots__/*.png` 를 코드와 **같이 커밋**한다.
   의도하지 않은 변경이면 코드를 고친다.

공지 배너(`src/data/banner.json`)·공지 팝업을 켜면 첫 화면이 달라지므로 그때도 갱신한다.

## 조합 (48장, 첫 화면만)

페이지 6(홈·박막 주문서·문의·FAQ·소재 라이브러리·M44) × 영어/한국어 × 데스크톱 1440×900/모바일 390×844 × 라이트/다크.
다크는 사이트와 같은 방식(`localStorage['vanam-theme']` → `html[data-theme]`)으로 켠다.

## 안전·고정 장치

- 127.0.0.1 검사 서버 밖으로 나가는 요청은 전부 막는다. 검사 서버에도 GET/HEAD 만 보낸다(폼 제출 없음).
- 검사 서버(`server.mjs`)는 임시 폴더의 빈 D1 + 가짜 값으로만 뜬다. `.dev.vars`·`~/vanam-data/local.vars`·운영 D1 을 쓰지 않는다.
- 글꼴: jsdelivr 의 Pretendard CSS 요청을 가로채 `fonts/PretendardVariable.woff2`(SIL OFL 1.1, `fonts/Pretendard-LICENSE.txt`)로 바꾼다.
- 동작 줄이기(reduced-motion) + `screenshot.css` 로 애니메이션·transition 을 끄고 `.v-reveal` 을 처음부터 보이게 한다. 히어로 영상은 포스터만.
- 가림(mask): `[data-krw]`(환율로 다시 계산되는 가격). 지금 찍는 첫 화면에는 해당 요소가 없다.
- 포트를 바꾸려면 `VISUAL_PORT=4600 npm run visual`.
