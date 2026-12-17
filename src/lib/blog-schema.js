// 블로그 글 스키마(zod) — 한 곳에서 정의해 셋이 같이 쓴다:
//   · src/content.config.ts 의 blog 컬렉션(빌드가 JSON 을 읽을 때)
//   · api/linkedin/ingest(자동 게시 — 이 스키마를 통과한 JSON 만 커밋한다)
//   · scripts/test-linkedin-ingest.mjs(테스트)
// 그래서 "Worker 가 만든 JSON 이 빌드에서 깨지는" 일이 생기지 않는다.
//
// ⚠ .js 이고 astro/zod 만 import 한다 — node 테스트가 빌드 없이 확인한다(astro:content 는 빌드 안에서만 있다).
// ⚠ 필드를 바꾸면 keystatic.config.ts 의 blog 컬렉션도 같이 고친다.
import { z } from 'astro/zod';

// Keystatic 등 편집기가 선택 필드를 비워 ''/null 로 저장해도 빌드가 깨지지 않도록
// optional 필드를 관대하게 처리하는 헬퍼 (''/null → undefined)
/** @template {import('astro/zod').ZodTypeAny} T @param {T} s */
export const opt = (s) => z.preprocess((v) => (v === '' || v === null ? undefined : v), s.optional());

// 링크드인 글 등을 등록한다. 사람이 Keystatic 으로 쓰거나, 회사 페이지 글은 api/linkedin/ingest 가 자동으로 쓴다.
// url = 링크드인 원문 링크, excerpt = 요약.
export const blogSchema = z.object({
  title: z.string(),                 // 글 제목 (EN)
  title_ko: opt(z.string()),   // 글 제목 (KO)
  url: opt(z.string().url()),  // 링크드인 등 원문 링크 (있으면 클릭 시 이동)
  linkedinUrl: opt(z.string()),// 링크드인 글 주소 — 상세 페이지 본문 아래 임베드(lib/linkedin-embed.js) · url 이 없을 때 목록 카드 링크
  // 임베드 iframe 높이(px) — 데스크톱(화면 816px 이상). 비우면 고정값 721. 특별한 글을 손으로 조정할 때만 넣는다.
  embedHeight: opt(z.number().int().min(300).max(2000)),
  // 임베드 iframe 높이(px) — 모바일(화면 816px 미만). 비우면 고정값 715. 특별한 글을 손으로 조정할 때만 넣는다.
  embedHeightMobile: opt(z.number().int().min(300).max(2400)),
  category: z.enum(['linkedin', 'agent']).default('linkedin'),  // 글 출처 — 목록 필터 칩
  body: opt(z.string()),        // 본문(마크다운) — 있으면 상세 페이지(/blog/…) 생성 + 카드가 내부로 연결(SEO 색인)
  body_ko: opt(z.string()),     // 본문 한글판 — 비우면 영문 본문 폴백
  images: opt(z.array(z.string())),  // 본문 아래 사진 갤러리 (Keystatic 업로드 경로 배열)
  excerpt: opt(z.string()),    // 요약 (EN)
  excerpt_ko: opt(z.string()), // 요약 (KO)
  date: opt(z.coerce.date()),
  thumbnail: opt(z.string()),  // 썸네일 이미지 (추후)
  published: z.boolean().default(true),  // false면 목록에서 제외 (초안·예시용)
  order: z.number().default(0),
});
