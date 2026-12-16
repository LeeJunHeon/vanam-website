// astro.config.mjs 의 blogIndexModule 이 빌드 때 만드는 가상 모듈 — 기존 블로그 글 최소 목록(본문 없음).
declare module 'virtual:vanam-blog-index' {
  const rows: { slug: string; title: string; title_ko: string; url: string; linkedinUrl: string }[];
  export default rows;
}
