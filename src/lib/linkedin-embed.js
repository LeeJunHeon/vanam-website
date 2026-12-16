// LinkedIn 글 임베드 주소 — 블로그 상세(BlogPost.astro)와 자동 게시(linkedin-ingest)가 같이 쓴다.
//
// 규칙:
//   · 글 주소에서 URN 종류(activity | ugcPost | share)와 번호를 그대로 꺼내 공식 임베드 경로로 바꾼다.
//     ⚠ 종류를 activity 로 바꿔 넣지 않는다. share 번호를 urn:li:activity:<번호> 로 넣으면
//       LinkedIn 오류 화면이 나온다(2026-12 실측 — embed/feed/update/urn:li:share:<번호> 는 정상).
//   · 끝에 ?collapsed=1 을 붙인다 — 본문이 접힌 카드로 나와 높이가 일정해진다
//     (2026-12-16 실측 — iframe 실제 폭 550px(데스크톱)에서 일반 글 532~648px · 360px 화면(iframe 310px)에서 466~691px).
//   · 번호가 없는 주소(pulse 아티클·뉴스레터 등)는 임베드를 만들지 않는다(undefined).
//   · 옛 주소 모양 /posts/<이름>-activity-<번호>-<꼬리> 도 activity 로 읽는다(예전 함수와 같은 동작).
//
// ⚠ .js 이고 다른 모듈을 import 하지 않는다 — node 테스트(scripts/test-linkedin-embed.mjs)가 빌드 없이 확인한다.

// 높이는 화면 폭에 따라 두 값 중 하나(BlogPost.astro — CSS 사용자 정의 속성 + 미디어 쿼리, JS 없음):
//   · 데스크톱(화면 ≥ EMBED_BREAKPOINT): embedHeight — 틀이 최대 폭 552px(iframe 550px)에 도달한 상태
//   · 모바일(화면 < EMBED_BREAKPOINT): embedHeightMobile — 360px 화면의 iframe 310px 기준으로 잰 값
//     (그보다 넓은 화면에서는 iframe 이 넓어져 내용이 짧아지므로 넘치지 않는다. 360px 보다 좁은 화면은 안에서 스크롤될 수 있다)
//   값은 '실측 내용 높이 + 24'. 기본값보다 클 때만 글 JSON 에 넣는다.

/** 데스크톱 기본 높이(px) — 일반 글 실측 최대 648 + 24 ≈ 680(기존 값 유지). 글마다 다르면 embedHeight. */
export const EMBED_DEFAULT_HEIGHT = 680;
/** 모바일 기본 높이(px) — 높이 값이 필요 없는 일반 글 38편의 360px 화면 실측 최댓값 691 + 24. 글마다 다르면 embedHeightMobile. */
export const EMBED_DEFAULT_HEIGHT_MOBILE = 715;
/** 리포스트 높이(px) — 자동 게시가 원문 없는 리포스트에 넣는다. 실측 리포스트 2편(데스크톱 596·971 / 모바일 495·705)의 최댓값 + 24. */
export const EMBED_REPOST_HEIGHT = 995;
export const EMBED_REPOST_HEIGHT_MOBILE = 729;
/** iframe 최대 폭(px) — LinkedIn 임베드 카드의 기본 폭(틀 기준, 테두리 포함). 좁은 화면에서는 100%. */
export const EMBED_MAX_WIDTH = 552;
/** 데스크톱/모바일 높이가 갈리는 화면 폭(px) — 틀이 552px 에 닿는 폭 = 552 + 본문 좌우 여백(.v-wrap px-6 = 24×2).
 *  ⚠ BlogPost.astro 의 min-[600px]: 와 같아야 한다(Tailwind 클래스는 문자열 그대로 있어야 빌드에 잡혀 상수로 못 넣는다). */
export const EMBED_BREAKPOINT = 600;

const URN_RE = /urn:li:(activity|ugcPost|share):(\d+)/;
const LEGACY_RE = /activity[-:](\d+)/;

/**
 * 글 주소 → { kind, id } (번호가 없으면 null).
 * @param {unknown} u
 * @returns {{ kind: 'activity' | 'ugcPost' | 'share', id: string } | null}
 */
export function linkedInUrnOf(u) {
  if (typeof u !== 'string' || !u) return null;
  // 주소에 %3A 로 인코딩된 URN 이 오는 경우도 있다(공유 버튼 주소 등)
  let s = u;
  try { s = decodeURIComponent(u); } catch { /* 잘못된 % 표기는 원문 그대로 본다 */ }
  const m = s.match(URN_RE);
  if (m) return { kind: /** @type {'activity' | 'ugcPost' | 'share'} */ (m[1]), id: m[2] };
  const l = s.match(LEGACY_RE);
  return l ? { kind: 'activity', id: l[1] } : null;
}

/**
 * 글 주소 → 임베드 주소(번호가 없으면 undefined).
 * @param {unknown} u
 * @returns {string | undefined}
 */
export function toLinkedInEmbed(u) {
  const urn = linkedInUrnOf(u);
  return urn ? `https://www.linkedin.com/embed/feed/update/urn:li:${urn.kind}:${urn.id}?collapsed=1` : undefined;
}
