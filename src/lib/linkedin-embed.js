// LinkedIn 글 임베드 주소 — 블로그 상세(BlogPost.astro)와 자동 게시(linkedin-ingest)가 같이 쓴다.
//
// 규칙:
//   · 글 주소에서 URN 종류(activity | ugcPost | share)와 번호를 그대로 꺼내 공식 임베드 경로로 바꾼다.
//     ⚠ 종류를 activity 로 바꿔 넣지 않는다. share 번호를 urn:li:activity:<번호> 로 넣으면
//       LinkedIn 오류 화면이 나온다(2026-12 실측 — embed/feed/update/urn:li:share:<번호> 는 정상).
//   · 끝에 ?collapsed=1 을 붙인다 — 본문이 접힌 카드로 나와 높이가 일정해진다
//     (2026-12-17 실측 — iframe 실제 폭 766px(데스크톱)에서 일반 글 532~697px · 360px 화면(iframe 310px)에서 466~691px).
//   · 번호가 없는 주소(pulse 아티클·뉴스레터 등)는 임베드를 만들지 않는다(undefined).
//   · 옛 주소 모양 /posts/<이름>-activity-<번호>-<꼬리> 도 activity 로 읽는다(예전 함수와 같은 동작).
//
// ⚠ .js 이고 다른 모듈을 import 하지 않는다 — node 테스트(scripts/test-linkedin-embed.mjs)가 빌드 없이 확인한다.

// 높이는 모든 글에 같은 고정값 — 화면 폭에 따라 두 값 중 하나(BlogPost.astro — CSS 사용자 정의 속성 + 미디어 쿼리, JS 없음):
//   · 데스크톱(화면 ≥ EMBED_BREAKPOINT): 틀이 최대 폭 768px(본문 칸 max-w-3xl, iframe 766px)에 도달한 상태
//     + 두 칸 구간(화면 ≥ EMBED_TWO_COL_BREAKPOINT): 상세 페이지 오른쪽 칸 — iframe 464px(화면 1024)~528px(화면 ≥1200)
//       (12-17 틀 테두리를 없애 실측 때보다 2px 넓다 — 아래 실측 462~526px 와 같은 구간이고 768px 미만)
//   · 모바일(화면 < EMBED_BREAKPOINT): 360px 화면(iframe 310px) 기준
//   일반 글(사진 1장)이 카드 안 스크롤 없이 들어가는 높이다. 그보다 긴 글(리포스트·영상·링크 카드 등)은
//   iframe 안에서 스크롤된다(scrolling·overflow 로 막지 않는다). 글마다 높이를 따로 두지 않는다.
//   2026-12-17 실측(공개 임베드 · collapsed=1) — 사진 1장 글 19편: iframe 766px(기준점 바로 위)·765px(바로 아래) 최대 648,
//     360px 화면(iframe 310px) 최대 691, 310~765px 전 구간 최대 691 · 사진 여러 장 17편: 766px 608, 전 구간 최대 666.
//   2026-12-17 두 칸 구간 실측(같은 방법) — 사진 1장 글 19편: iframe 462px 최대 648 · 526px 최대 648(450~530px 20px 간격도 최대 648)
//     · 사진 여러 장 17편 608 → EMBED_HEIGHT(680) 그대로 들어가 두 칸 전용 높이는 두지 않는다.
//     긴 글(리포스트 14편 547~1,661 · 영상 1편 861/941)은 카드 안에서 스크롤된다.
// ⚠ iframe 폭은 어떤 화면에서도 768px 미만이어야 한다 — 768px 부터 LinkedIn 이 사진을 자르지 않는 큰 배치로 바뀌어 카드가 1,040~1,420px 가 된다.

/** 넓은 화면(≥ EMBED_BREAKPOINT) 고정 높이(px) — 사진 1장 글 최대 648 이 들어간다. */
export const EMBED_HEIGHT = 680;
/** 좁은 화면(< EMBED_BREAKPOINT) 고정 높이(px) — 사진 1장 글 최대 691(360px 화면) 이 들어간다. */
export const EMBED_HEIGHT_MOBILE = 715;
/** 틀 최대 폭(px, 테두리 포함) — 본문 칸(.post-body max-w-3xl)과 같다. 좁은 화면에서는 100%. */
export const EMBED_MAX_WIDTH = 768;
/** 데스크톱/모바일 높이가 갈리는 화면 폭(px) — 틀이 768px 에 닿는 폭 = 768 + 본문 좌우 여백(.v-wrap px-6 = 24×2).
 *  ⚠ BlogPost.astro 의 min-[816px]: 와 같아야 한다(Tailwind 클래스는 문자열 그대로 있어야 빌드에 잡혀 상수로 못 넣는다). */
export const EMBED_BREAKPOINT = 816;
/** 상세 페이지 두 칸 배치(왼쪽 제목·본문 / 오른쪽 임베드)가 시작되는 화면 폭(px) = Tailwind lg(64rem).
 *  ⚠ BlogPost.astro 의 lg:grid … 와 같아야 한다(global.css 에서 --breakpoint-lg 를 바꾸지 않는다 — 테스트가 확인). */
export const EMBED_TWO_COL_BREAKPOINT = 1024;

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
