// scripts/lib/blog-baseline.mjs — 사람이 검수한 기준 블로그 글(53편) 고정 목록 · 블로그 JSON 읽기.
//
// 왜: 자동 게시(api/linkedin/ingest)가 블로그 글을 계속 더한다. "모든 글이 이 회귀를 지킨다"는 테스트가 전체 글을 보면,
//   자동 게시 글 하나(예: 번역 실패로 원문이 들어간 글 — 일부러 그렇게 게시한다)로 Cloudflare 빌드가 실패한다
//   (2026-12-17 2dc5007 자동 게시 뒤 빌드 실패). 그래서 사람이 쓴 번역·문구를 기준으로 삼는 회귀(언어 양방향·용어·
//   marked 기본 변환과 같은지 등)는 이 목록의 글로 한정한다. 자동 게시가 커밋 전에 스스로 보장하는 조건(스키마·금지 문자열·
//   임베드 주소 등)은 전체 글을 그대로 본다 — scripts/test-auto-post-gates.mjs 가 실제 자동 게시 표본으로 그 보장을 확인한다.
//
// 목록: 2026-12-17 기준 사람이 옮기고 검수한 53편(자동 게시 첫 커밋 2dc5007 의 3편 제외). 기준 글을 지우거나 이름을 바꾸면
//   여기서도 고친다(없는 글은 loadBaseline 이 실패로 알린다 — 회귀 범위가 조용히 줄지 않게).
import { readdirSync, readFileSync } from 'node:fs';

export const BLOG_DIR = 'src/content/blog';
export const BASELINE_SLUGS = Object.freeze([
  'aim-photonics-session',
  'ces-2025-announcement',
  'ces-2025-booth-visitors',
  'ces-2025-countdown',
  'ces-2025-day-1',
  'ces-2025-wrap-up',
  'dips-1000-global-relay-ir-berlin',
  'east-meets-west-hawaii-2026',
  'electronica-2024-announcement',
  'electronica-2024-munich',
  'from-optics-to-quantum-thin-films',
  'from-tokyo-to-hawaii',
  'hktdc-hong-kong-electronics-fair-2024',
  'ifa-berlin-2025-around-the-corner',
  'ifa-berlin-2025-live',
  'ifa-berlin-2025-one-month',
  'k-startup-pitch-contest-winner',
  'kist-europe-saarland-ibk-program',
  'luminate-accelerator-cohort-8-selected',
  'luminate-cohort-8-thank-you',
  'luminate-first-in-person-week-rochester',
  'luminate-in-person-week-optics-tour',
  'luminate-portfolio-company',
  'luminate-program-completion',
  'luminate-regional-showcase',
  'motionlab-berlin-ir-program',
  'mrs-fall-2024-boston-announcement',
  'mrs-fall-2024-boston-live',
  'mrs-fall-2024-thank-you',
  'mrs-fall-2025-boston-announcement',
  'mrs-fall-2025-d-18',
  'mrs-fall-2025-one-week',
  'mrs-fall-2025-wrap-up',
  'nano-korea-2025-wrap-up',
  'nano-korea-2025',
  'photonics-west-2026-wrap-up',
  'photonics-west-booth-visit-thanks',
  'photonics-west-thank-you-spie',
  'rochester-business-journal-feature',
  'sedex-2024-coex-seoul',
  'selectusa-summit-2025-announcement',
  'selectusa-summit-2025-second-place',
  'selectusa-summit-2026-announcement',
  'selectusa-summit-2026-first-place',
  'selectusa-summit-2026-thank-you',
  'spie-photonics-west-2026-announcement',
  'spie-photonics-west-2026-day-1',
  'spie-photonics-west-2026-one-week',
  'takeoff-tokyo-2026-semifinalists-repost',
  'takeoff-tokyo-2026-thanks',
  'takeoff-tokyo-sahar-ayachi-repost',
  'welcome-to-vanam-inc',
  'world-it-show-2025',
]);

/** 블로그 JSON 전부(slug 순). @param {string} [dir] @returns {{ slug: string, data: Record<string, any> }[]} */
export function loadBlogFiles(dir = BLOG_DIR) {
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => ({ slug: f.slice(0, -5), data: JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')) }));
}

/**
 * 전체 글 → 기준 글 · 그 밖(자동 게시 등). 기준 목록에 있는데 파일이 없으면 missing.
 * @param {{ slug: string, data: Record<string, any> }[]} files
 */
export function splitBaseline(files) {
  const set = new Set(BASELINE_SLUGS);
  const have = new Set(files.map((f) => f.slug));
  return {
    baseline: files.filter((f) => set.has(f.slug)),
    others: files.filter((f) => !set.has(f.slug)),
    missing: BASELINE_SLUGS.filter((s) => !have.has(s)),
  };
}
