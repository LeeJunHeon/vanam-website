// LinkedIn 글 임베드 주소 — 블로그 상세(BlogPost.astro)와 자동 게시(linkedin-ingest)가 같이 쓴다.
//
// 규칙:
//   · 글 주소에서 URN 종류(activity | ugcPost | share)와 번호를 그대로 꺼내 공식 임베드 경로로 바꾼다.
//     ⚠ 종류를 activity 로 바꿔 넣지 않는다. share 번호를 urn:li:activity:<번호> 로 넣으면
//       LinkedIn 오류 화면이 나온다(2026-12 실측 — embed/feed/update/urn:li:share:<번호> 는 정상).
//   · 끝에 ?collapsed=1 을 붙인다 — 본문이 접힌 카드로 나와 높이가 일정해진다
//     (폭 552px 에서 일반 글 608~648px · 리포스트 약 1,120px, 2026-12 실측).
//   · 번호가 없는 주소(pulse 아티클·뉴스레터 등)는 임베드를 만들지 않는다(undefined).
//   · 옛 주소 모양 /posts/<이름>-activity-<번호>-<꼬리> 도 activity 로 읽는다(예전 함수와 같은 동작).
//
// ⚠ .js 이고 다른 모듈을 import 하지 않는다 — node 테스트(scripts/test-linkedin-embed.mjs)가 빌드 없이 확인한다.

/** iframe 기본 높이(px). 글마다 다르면 블로그 JSON 의 embedHeight 로 덮는다. */
export const EMBED_DEFAULT_HEIGHT = 680;
/** 리포스트 iframe 높이(px) — 원본 글 카드가 한 겹 더 들어가 일반 글보다 길다(실측 1,123px + 여유). */
export const EMBED_REPOST_HEIGHT = 1160;
/** iframe 최대 폭(px) — LinkedIn 임베드 카드의 기본 폭. 좁은 화면에서는 100%. */
export const EMBED_MAX_WIDTH = 552;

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
