// LinkedIn 회사 페이지 글 → 블로그 자동 게시 수신 — 서버끼리 통신하는 주소(Make 시나리오만 부른다).
//
// Make 가 매일 09:30 KST 에 회사 페이지 최근 글(List Company Posts)을 묶어 보낸다:
//   POST /api/linkedin/ingest   Content-Type: application/json · X-Ingest-Key: <LINKEDIN_INGEST_KEY>   본문 {"posts":[…]} 또는 […]
//   ?dry=1 → GitHub 커밋 · D1 기록 · 구글챗 알림만 빼고 모두 한다(AI 번역·LinkedIn 대조·GitHub 경로 확인 포함). 만들어질 JSON 전체를 돌려준다.
//
// 응답: 인증·형식 오류만 4xx/5xx(405 · 503 기능 꺼짐 · 429 · 401 · 400 · 413). 그 밖의 처리 결과는 모두 200 + JSON 요약 —
//   글 하나가 실패해도 Make 시나리오가 오류로 꺼지지 않게.
//
// 보안(paypal/webhook.ts 패턴): 이 주소는 인터넷에 열려 있다.
//   · 비밀값 LINKEDIN_INGEST_KEY 가 없거나 32자 미만이면 기능 자체를 끈다(503) — 약한 키로 열리지 않게.
//   · 키 대입을 막으려고 인증 전에 횟수를 센다(linkedinIngest 시간당 30회 — 맞는 키면 되돌린다) · 키 비교는 상수 시간.
//   · AI 가 쓴 제목은 꺾쇠를 빼고(cleanTitle), 블로그 JSON-LD 는 꺾쇠를 이스케이프한다(lib/json-ld.js) — </script> 탈출 방지.
//   · 커밋 전에 블로그 스키마·금지 문자열 검사 · 본문 HTML 은 상세 페이지에서 이스케이프된다(lib/blog-markdown.js).
//   · 비밀값·응답 본문은 로그·알림·응답에 싣지 않는다.
//
// 처리 규칙(순수 함수는 lib/linkedin-ingest.js — 테스트 scripts/test-linkedin-ingest.mjs):
//   대상: 작성자 = 반암 회사 페이지 · PUBLIC · PUBLISHED · id 가 urn:li:(share|ugcPost|activity):번호 · 기준 시각 이후.
//   중복: 기존 블로그 글(빌드 때 번들에 넣은 최소 목록)의 번호와 같거나 작성 시각 ±3초 · D1 에 published.
//   한 요청 최대 3건(오래된 글부터) — 나머지는 pending 으로 응답하고 다음 요청 때 이어서.
//   글마다: LinkedIn 공개 임베드 대조 → (원문이 있으면) 번역 메모리 예시 고르기(lib/linkedin-tm.js — 추가 AI 호출 없음) → Workers AI 번역·제목
//     → AI 특수 문자 정리 → 숫자·언어·용어(박막) 검사(1회 재생성) → JSON → 스키마·금지 문자열.
//   통과한 글은 GitHub 한 커밋으로 묶는다 → Cloudflare 가 다시 빌드해 몇 분 뒤 사이트에 반영된다.
//
// 두 번 게시 막기: 글마다 '처리 중'(processing) 표시 → 커밋 직전 slug 와 함께 '커밋 중'(committing) 표시 → 커밋 → published.
//   커밋 뒤 D1 기록 전에 끊기면 다음 요청이 저장소에서 그 slug 파일을 찾아 published 로 기록만 한다.
//   ref 갱신 응답이 끊겨도 main 을 다시 읽어 우리 커밋이면 성공으로 본다(lib/linkedin-github.ts).
// 시도 횟수(3회면 failed)는 글 자체의 문제(LinkedIn 불일치·AI 오류·스키마 등)만 센다 — AI 무료 한도·GitHub 토큰/장애·D1 장애는 세지 않는다.
//
// 하위 요청(외부 fetch) 예산 — 요청당 50개 이하: LinkedIn 대조 3 + GitHub 경로 확인 3~9 + 커밋(파일 3 + 5, 충돌 재시도 +5) + 구글챗 최대 9
//   + 반영 안 됨 알림 1번(웹훅 대체 포함 최대 3) ≈ 최대 37.
//   D1·Workers AI 는 바인딩 호출이다. 응답의 subrequests 에 실제 외부 fetch 수를 담는다.
import type { APIRoute } from 'astro';
import { env as cfEnv } from 'cloudflare:workers';
import blogRows from 'virtual:vanam-blog-index';
import tmRows from 'virtual:vanam-translation-memory';
import { db, type D1 } from '../../../lib/db';
import { rateLimit, rateRefund, tooMany } from '../../../lib/rate-limit';
import { sendChat } from '../../../lib/chat-send';
import { blogSchema } from '../../../lib/blog-schema.js';
import { blogPageTitle } from '../../../lib/blog-meta.js';
import { contentGuardViolations } from '../../../lib/source-guard.js';
import { chatThreadKey } from '../../../lib/chat-thread.js';
import { pathExists, commitFiles, type SubCounter } from '../../../lib/linkedin-github';
import { selectTmExamples } from '../../../lib/linkedin-tm.js';
import {
  MIN_INGEST_KEY_LEN, BODY_LIMIT, MAX_PER_REQUEST, MAX_ATTEMPTS, AI_MODEL, SLUG_RE, REPOST_BODY,
  pickTitle, findUndeployed, timingSafeEqualStr, cleanSecret, extractPosts, normalizePost, eligibility, urnTimeMs, kstDateOf, isAfterCutoff,
  indexFromRows, isDuplicate, littleTextToPlain, srcLangOf, excerptOf, dateWords, ensureMetaDescription,
  judgeTranslation, onlyTermsFailed, retryNoteFor, reviewReasonText, sanitizeAiText, cleanTitle, slugBase, uniqueSlug, repostTitles, buildAiRequest, extractAiText, parseAiJson,
  AI_CHAT_OPTIONS, isAiQuotaError, aiErrorCode, classifyEmbedCheck, embedCheckUrlOf, buildPostObject, serializePost, placeByLanguage, koPageUrl, postUrlOf,
} from '../../../lib/linkedin-ingest.js';

export const prerender = false;

const MAX_POSTS_READ = 100; // 한 요청에서 살펴볼 글 객체 수(Make 는 처음 20개)
const BLOG_DIR = 'src/content/blog';
const CLAIM_TTL_MS = 10 * 60 * 1000; // '처리 중' 표시 유효 시간

const json = (b: unknown, s = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra } });

/** POST 가 아니면 405 */
export const ALL: APIRoute = async () => json({ ok: false, error: 'method_not_allowed' }, 405, { Allow: 'POST' });

type AiBinding = { run: (model: string, input: unknown) => Promise<unknown> };
type Row = { urn: string; ts_ms: number; status: string; slug: string | null; title: string | null; title_ko: string | null; attempts: number; last_error: string | null; updated_at?: string | null };
type Item = { urn: string; id: string; ts: number; commentary: string };
type Ready = {
  item: Item; slug: string; path: string; content: string; obj: Record<string, unknown>;
  title: string; title_ko: string; check: string; needsReview: boolean; reviewReason: string | null;
  /** 번역 확인 필요일 때 번역 칸 처리 — source: 원문을 넣음(숫자 불일치·번역 안 됨) · ai: AI 번역을 그대로 둠(용어만 어긋남) */
  reviewAction: 'source' | 'ai' | null;
  /** 번역 메모리 사용 내역(시험 모드 응답에서 확인용 — 리포스트 표준 문장 글은 null) */
  memory: MemoryInfo | null;
};
type Processed = { urn: string; slug: string | null; status: 'published' | 'dry_run' | 'pending' | 'failed'; title: string | null; title_ko: string | null; reason?: string; needsReview?: boolean; reviewReason?: string | null; reviewAction?: 'source' | 'ai' | null };
/** 번역 메모리 사용 내역 — slugs: 예시로 준 기존 글 · fallback: 겹침이 없어 최근 글로 대신함 · chars: 예시 본문 합계 */
type MemoryInfo = { slugs: string[]; fallback: boolean; chars: number };

function envStr(name: 'LINKEDIN_INGEST_KEY' | 'GITHUB_BLOG_TOKEN'): string {
  return cleanSecret((cfEnv as Record<string, unknown> | undefined)?.[name]);
}

/** AI 답의 판정 순위 — 통과 2 · 용어만 어긋남 1(번역은 쓸 수 있다) · 그 밖 0. */
const rank = (v: ReturnType<typeof judgeTranslation>) => (v.ok ? 2 : onlyTermsFailed(v) ? 1 : 0);

export const POST: APIRoute = async ({ request }) => {
  // ── 1. 기능 켜짐(비밀값 32자 이상) ──
  const key = envStr('LINKEDIN_INGEST_KEY');
  if (key.length < MIN_INGEST_KEY_LEN) {
    console.warn(`[linkedin-ingest] 비활성 — LINKEDIN_INGEST_KEY ${key ? `${MIN_INGEST_KEY_LEN}자 미만` : '미설정'}`);
    return json({ ok: false, error: 'disabled' }, 503);
  }
  // ── 2. 횟수 제한(인증 전) · 3. 키 확인(상수 시간) ──
  const d = await db();
  const rl = await rateLimit(d, 'linkedinIngest', request);
  if (!rl.ok) return tooMany(rl.retryAfterSec);
  if (!timingSafeEqualStr((request.headers.get('X-Ingest-Key') ?? '').trim(), key)) {
    console.warn('[linkedin-ingest] 키 불일치');
    return json({ ok: false, error: 'unauthorized' }, 401);
  }
  // 맞는 키는 세지 않은 것과 같다(관리자 로그인과 같은 방식) — 시간당 30회는 '틀린 키'에만 걸린다.
  //   Make 는 여러 고객이 같은 나가는 IP 를 쓰므로, 남이 틀린 키로 30회를 채우면 그 시간의 정상 요청이 막힐 수는 있다(다음 날 다시 처리됨).
  await rateRefund(d, 'linkedinIngest', request);
  // ── 4. 본문 ──
  let raw = '';
  try { raw = await request.text(); } catch { return json({ ok: false, error: 'bad_request' }, 400); }
  if (raw.length > BODY_LIMIT) return json({ ok: false, error: 'too_large', limit: BODY_LIMIT }, 413);
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return json({ ok: false, error: 'bad_json' }, 400); }
  const posts = extractPosts(parsed);
  if (!posts) return json({ ok: false, error: 'bad_shape', expected: '{"posts":[...]} 또는 [...]' }, 400);

  const dry = new URL(request.url).searchParams.get('dry') === '1';
  if (!dry && !d) return json({ ok: false, error: 'no_db' }, 503);
  return json(await ingest(posts, { dry, d }));
};

async function ingest(posts: unknown[], { dry, d }: { dry: boolean; d: D1 | null }) {
  const sub: SubCounter = { n: 0 };
  const summary = {
    ok: true, dry,
    received: posts.length, eligible: 0, skippedExisting: 0, beforeCutoff: 0,
    processed: [] as Processed[],
    pending: [] as { urn: string; reason: string }[],
    errors: [] as { urn?: string; reason: string }[],
    excluded: [] as { index: number; urn?: string; reason: string }[],
    drafts: undefined as undefined | { path: string; json: Record<string, unknown>; check: string; needsReview: boolean; reviewReason: string | null; reviewAction: 'source' | 'ai' | null; memory: MemoryInfo | null }[],
    commit: undefined as undefined | string,
    model: AI_MODEL,
    notified: [] as { ref: string; sent: boolean; reason: string }[],
    /** 게시했는데 지금 배포에 없는 글(빌드 실패 가능) — 시험 모드에서도 담는다(lib/linkedin-ingest.js findUndeployed) */
    undeployed: [] as ReturnType<typeof findUndeployed>,
    subrequests: 0,
  };
  const known = indexFromRows(blogRows);

  // ── D1 기록 ──
  let rows: Row[] = [];
  if (d) {
    try {
      const r = await d.prepare(`SELECT urn, ts_ms, status, slug, title, title_ko, attempts, last_error, updated_at FROM linkedin_posts`).all<Row>();
      rows = r.results ?? [];
    } catch (e) {
      console.error('[linkedin-ingest] D1 읽기 실패:', (e as Error)?.name ?? 'Error');
      if (!dry) {
        summary.ok = false;
        summary.errors.push({ reason: 'd1_read_failed' });
        await notify({ dry, published: [], failures: [{ urn: '(요청 전체)', reason: 'd1_read_failed — 아무 글도 처리하지 않았습니다', attempts: null, final: false }], review: [] });
        return finish(summary, sub);
      }
    }
  }
  const byUrn = new Map(rows.map((r) => [r.urn, r]));

  // ── 게시했는데 사이트에 반영되지 않은 글(조용한 실패 감지) ──
  //   빌드 때 글 목록(지금 배포된 빌드의 글)에 slug 가 없으면 Cloudflare 빌드가 실패했을 수 있다. 실제 실행이면 매번 알린다.
  summary.undeployed = findUndeployed(rows, blogRows.map((r) => r.slug), Date.now());
  if (summary.undeployed.length) {
    console.error(`[linkedin-ingest] 게시했지만 배포에 없는 글 ${summary.undeployed.length}건:`, summary.undeployed.map((u) => u.slug).join(', '));
    if (!dry) {
      sub.n++; // 웹훅 대체 전송이 있으면 실제 fetch 는 더 많을 수 있다(최대 3곳)
      const text = `❌ 게시했지만 사이트에 반영되지 않음 — ${summary.undeployed.length}건 (빌드 실패 가능)\n저장소에는 커밋됐는데 지금 배포에 없습니다. Cloudflare Workers Builds 의 최근 빌드 기록을 확인해 주세요.\n${summary.undeployed.map((u) => `• ${u.slug}\n  게시 ${u.publishedAt} (${u.ageMin}분 전)\n  원문: ${postUrlOf(u.urn)}`).join('\n')}`;
      const r = await sendChat(text, { tag: 'linkedin', ref: 'undeployed', channel: 'linkedin' });
      summary.notified.push({ ref: 'undeployed', sent: r.sent, reason: r.reason });
      if (!r.sent) console.error(`[linkedin-ingest] 알림 전송 안 됨(undeployed): ${r.reason}`);
    }
  }
  const published = rows.filter((r) => r.status === 'published').map((r) => ({ id: r.urn.split(':').pop() ?? null, ts: Number(r.ts_ms) }));

  // ── 대상 고르기 ──
  const cands: Item[] = [];
  posts.slice(0, MAX_POSTS_READ).forEach((rawPost, index) => {
    const p = normalizePost(rawPost);
    const e = eligibility(p);
    if (!e.ok || !p) { summary.excluded.push({ index, ...(p?.urn ? { urn: p.urn } : {}), reason: e.ok ? 'not_object' : e.reason }); return; }
    summary.eligible++;
    const ts = urnTimeMs(e.id);
    if (!isAfterCutoff(ts)) { summary.beforeCutoff++; return; }
    const me = { id: e.id, ts };
    if (isDuplicate(me, known) || isDuplicate(me, published)) { summary.skippedExisting++; return; }
    const row = byUrn.get(p.urn);
    if (row?.status === 'published' || row?.status === 'skipped') { summary.skippedExisting++; return; }
    if (row?.status === 'failed') { summary.errors.push({ urn: p.urn, reason: `failed_${row.attempts}_attempts` }); return; }
    if (isDuplicate(me, cands)) { summary.skippedExisting++; return; } // 같은 요청 안의 같은 글(다른 URN)
    cands.push({ urn: p.urn, id: e.id, ts, commentary: p.commentary });
  });
  if (posts.length > MAX_POSTS_READ) summary.errors.push({ reason: `truncated_to_${MAX_POSTS_READ}` });
  cands.sort((a, b) => a.ts - b.ts);
  const work = cands.slice(0, MAX_PER_REQUEST);
  for (const c of cands.slice(MAX_PER_REQUEST)) summary.pending.push({ urn: c.urn, reason: 'limit' });
  if (!work.length) return finish(summary, sub);

  const token = envStr('GITHUB_BLOG_TOKEN');
  const ai = (cfEnv as Record<string, unknown> | undefined)?.AI as AiBinding | undefined;
  const failures: { urn: string; reason: string; attempts: number | null; final: boolean }[] = [];

  /** 글 하나 실패 — pending(또는 failed) 기록 · 응답 · 알림 목록. */
  const fail = async (it: Item, reason0: string, opts: { count?: boolean; final?: boolean } = {}) => {
    const count = opts.count ?? true;
    let reason = reason0;
    let status: 'pending' | 'failed' = opts.final ? 'failed' : 'pending';
    let attempts: number | null = null;
    if (!dry && d) {
      try {
        const now = new Date().toISOString();
        const r = await d.prepare(
          `INSERT INTO linkedin_posts (urn, ts_ms, status, attempts, last_error, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
           ON CONFLICT(urn) DO UPDATE SET
             attempts = linkedin_posts.attempts + ?4,
             status = CASE WHEN ?3 = 'failed' OR linkedin_posts.attempts + ?4 >= ?7 THEN 'failed' ELSE 'pending' END,
             last_error = ?5,
             updated_at = ?6
           RETURNING attempts, status`,
        ).bind(it.urn, it.ts, status, count ? 1 : 0, reason.slice(0, 200), now, MAX_ATTEMPTS).first<{ attempts: number; status: string }>();
        if (r) { attempts = Number(r.attempts); if (r.status === 'failed') status = 'failed'; else if (count && attempts >= MAX_ATTEMPTS) status = 'failed'; }
      } catch (e) {
        // 기록이 안 됐으니 'failed' 로 멈춘 것도 아니다 — 다음 요청 때 다시 처리된다
        console.error('[linkedin-ingest] D1 기록 실패:', (e as Error)?.name ?? 'Error', it.urn);
        summary.errors.push({ urn: it.urn, reason: 'd1_write_failed' });
        status = 'pending';
        reason = `${reason} (D1 기록 실패)`;
      }
    }
    summary.errors.push({ urn: it.urn, reason });
    summary.processed.push({ urn: it.urn, slug: null, status, title: null, title_ko: null, reason });
    if (status === 'pending') summary.pending.push({ urn: it.urn, reason });
    failures.push({ urn: it.urn, reason, attempts, final: status === 'failed' });
  };

  // 커밋할 수 없는 상태면 AI 를 쓰기 전에 멈춘다(무료 한도 절약)
  if (!dry && !token) {
    for (const it of work) await fail(it, 'no_github_token', { count: false });
    await notify({ dry, published: [], failures, review: [] });
    return finish(summary, sub);
  }

  // 동시 요청 막기 — Make 가 시간 초과로 다시 보내 첫 요청과 겹쳐도 같은 글을 두 번 게시하지 않게.
  //   글마다 '처리 중' 표시(last_error = 'processing')를 원자적으로 건다. 10분이 지난 표시는 죽은 요청으로 보고 다시 가져간다.
  //   커밋 직전 표시('committing')도 10분 동안은 다른 요청이 가져가지 않는다.
  const claimed: Item[] = [];
  if (!dry && d) {
    const now = new Date();
    const stale = new Date(now.getTime() - CLAIM_TTL_MS).toISOString();
    for (const it of work) {
      try {
        const r = await d.prepare(
          `INSERT INTO linkedin_posts (urn, ts_ms, status, attempts, last_error, created_at, updated_at)
             VALUES (?1, ?2, 'pending', 0, 'processing', ?3, ?3)
           ON CONFLICT(urn) DO UPDATE SET last_error = 'processing', updated_at = ?3
             WHERE linkedin_posts.status = 'pending'
               AND (linkedin_posts.last_error IS NULL OR linkedin_posts.last_error NOT IN ('processing', 'committing') OR linkedin_posts.updated_at < ?4)
           RETURNING urn`,
        ).bind(it.urn, it.ts, now.toISOString(), stale).first<{ urn: string }>();
        if (r) claimed.push(it);
        else summary.pending.push({ urn: it.urn, reason: 'in_progress' });
      } catch (e) {
        console.error('[linkedin-ingest] 처리 중 표시 실패:', (e as Error)?.name ?? 'Error', it.urn);
        summary.pending.push({ urn: it.urn, reason: 'd1_claim_failed' });
      }
    }
  } else claimed.push(...work);

  // 지난 요청이 커밋 직전에 멈춘 글('committing' 표시가 남음) — 저장소에 그 파일이 이미 있으면 게시된 것으로 기록만 하고 넘어간다.
  //   (커밋은 됐는데 D1 기록 전에 Worker 가 끊겼거나 D1 이 실패한 경우 — 다시 번역해 다른 slug 로 두 번 게시하지 않게)
  let tokenRejected = false;
  for (const it of [...claimed]) {
    const row = byUrn.get(it.urn);
    if (row?.last_error !== 'committing' || !row.slug || !token) continue;
    const ex = await pathExists(token, sub, `${BLOG_DIR}/${row.slug}.json`);
    if (ex === false) continue; // 커밋이 안 됐다 — 처음부터 다시
    claimed.splice(claimed.indexOf(it), 1);
    if (ex === true) {
      if (!dry && d) await recordPublished(d, { urn: it.urn, ts: it.ts, slug: row.slug, title: row.title, title_ko: row.title_ko, sha: null });
      summary.processed.push({ urn: it.urn, slug: row.slug, status: dry ? 'dry_run' : 'published', title: row.title, title_ko: row.title_ko, reason: 'recovered_existing_commit' });
      continue;
    }
    if (ex === 'auth') tokenRejected = true;
    await fail(it, ex === 'auth' ? 'github_token_rejected' : 'github_recheck_failed', { count: false });
  }

  const takenEn = new Set([...known.map((k) => k.title), ...rows.map((r) => r.title ?? '')].filter(Boolean).map((t) => t.toLowerCase()));
  const takenKo = new Set([...known.map((k) => k.title_ko), ...rows.map((r) => r.title_ko ?? '')].filter(Boolean).map((t) => t.toLowerCase()));
  // 페이지 <title>(EN·KO) — 빌드 때 목록 + D1 기록(배포 전 글). 블로그 페이지끼리 <title> 이 겹치면 빌드 게이트가 실패한다(pickTitle).
  const takenPages = new Set<string>();
  for (const k of known) { if (k.title) takenPages.add(blogPageTitle(k.title, false)); if (k.title_ko || k.title) takenPages.add(blogPageTitle(k.title_ko || k.title, true)); }
  for (const r of rows) { if (r.title) takenPages.add(blogPageTitle(r.title, false)); if (r.title_ko || r.title) takenPages.add(blogPageTitle(r.title_ko || r.title || '', true)); }
  const takenSlugs = new Set([...known.map((k) => k.slug), ...rows.map((r) => r.slug ?? '')].filter(Boolean));
  const examples = [...new Map(known.filter((k) => k.title && k.title_ko).map((k) => [k.slug, k])).values()].slice(-8);
  const ready: Ready[] = [];
  let aiStopped = false;

  for (const it of claimed) {
    if (aiStopped) { await fail(it, 'ai_quota', { count: false }); continue; } // '처리 중' 표시도 풀린다
    if (tokenRejected) { await fail(it, 'github_token_rejected', { count: false }); continue; }
    try {
      const body = littleTextToPlain(it.commentary);
      const isEmpty = !body;

      // (a) LinkedIn 공개 임베드 대조
      const check = await embedCheck(it.urn, body, sub);
      if (check.result === 'mismatch') { await fail(it, `linkedin_mismatch:${check.reason}`); continue; }

      // (b) 번역·제목
      const date = kstDateOf(it.ts);
      const w = dateWords(date);
      let fields: { body: string; body_ko: string; title: string; title_ko: string };
      let needsReview = false;
      let reviewReason: string | null = null;
      let reviewAction: Ready['reviewAction'] = null;
      let memory: MemoryInfo | null = null;
      if (isEmpty) {
        const t = repostTitles(date);
        fields = { body: REPOST_BODY.en, body_ko: REPOST_BODY.ko, title: t.en, title_ko: t.ko };
      } else {
        if (!ai) { await fail(it, 'no_ai_binding', { count: false }); continue; }
        // 원문 언어는 해시태그·URL·이모지를 뺀 글로 정한다 — 언어 검사와 같은 기준(영어 해시태그가 많은 한국어 글도 한국어)
        const srcLang = srcLangOf(body);
        // 번역 메모리 — 원문 언어 쪽 본문이 가장 비슷한 기존 글 3편의 원문·번역 쌍(결정적 · 추가 AI 호출 없음 · 같은 글은 뺀다)
        const tm = selectTmExamples(tmRows, { source: body, srcLang, excludeIds: [it.id] });
        memory = { slugs: tm.examples.map((e) => e.slug), fallback: tm.fallback, chars: tm.chars };
        // 예시가 비거나 최근 글로 대신하면 로그에 남긴다(번역 품질이 조용히 떨어지지 않게 — 응답 drafts[].memory 에도 남는다)
        if (!tm.examples.length) console.warn('[linkedin-ingest] 번역 메모리 예시 없음 — 문체 표본만으로 번역', it.urn);
        else if (tm.fallback) console.warn('[linkedin-ingest] 번역 메모리: 겹치는 기존 글이 없어 최근 글로 대신', it.urn);
        // 첫 응답이 쓸 만하면(제목 있음) 붙잡아 둔다 — 재생성이 실패·깨져도 그걸로 '번역 확인 필요' 게시를 한다
        // 판정 = 숫자 일치 && 언어 검사(목표 언어로 번역됐는가 · 원문 그대로가 아닌가) — lib/linkedin-ingest.js judgeTranslation
        type Cand = { titleEn: string; titleKo: string; translation: string; verdict: ReturnType<typeof judgeTranslation> };
        let best: Cand | null = null;
        type Issue = Parameters<typeof retryNoteFor>[0][number];
        let lastReasons: Issue[] = [];
        const allReasons = new Set<Issue>(); // 두 시도의 사유를 모두 모아 알림에 쓴다
        for (let attempt = 0; attempt < 2; attempt++) {
          const req = buildAiRequest({
            source: body, srcLang, examples, memory: tm.examples,
            // 재생성 안내는 첫 시도의 실패 사유에 맞춘다(숫자 / 번역 안 됨 / 용어)
            retryNote: attempt ? retryNoteFor(lastReasons, srcLang === 'ko' ? 'en' : 'ko') : undefined,
          });
          let r: unknown;
          try {
            r = await runAi(ai, req);
          } catch (e) {
            if (!best) throw e;
            if ((e as { quota?: boolean })?.quota) aiStopped = true;
            allReasons.add('retry_error'); // 재생성이 돌지 못했다는 것을 알림에 남긴다(오류 코드는 runAi 가 로그에 남김)
            break;
          }
          const out = parseAiJson(extractAiText(r));
          // AI 가 새로 넣은 줄바꿈 방지 하이픈·특수 공백을 먼저 정리한다(원문에 있는 문자는 그대로) — 숫자·언어 검사·slug 보다 먼저
          const translation = sanitizeAiText(typeof out?.translation === 'string' ? out.translation : '', body).trim();
          const cand: Cand = {
            titleEn: cleanTitle(sanitizeAiText(out?.title_en, body)),
            titleKo: cleanTitle(sanitizeAiText(out?.title_ko, body)),
            translation,
            verdict: judgeTranslation(body, translation, srcLang),
          };
          // 응답이 JSON 이 아니면 'broken'(재생성 안내도 그에 맞춘다) · 제목이 빠졌으면 'titles' 를 더한다
          lastReasons = !out ? ['broken'] : cand.titleEn && cand.titleKo ? cand.verdict.reasons : [...cand.verdict.reasons, 'titles'];
          for (const x of lastReasons) if (x !== 'titles') allReasons.add(x);
          const good = cand.verdict.ok;
          // 더 나은 답으로만 바꾼다: 통과 > 용어만 어긋남(번역은 쓸 수 있다) > 그 밖. 같으면 먼저 받은 답을 둔다.
          if (cand.titleEn && cand.titleKo && (!best || rank(cand.verdict) > rank(best.verdict))) best = cand;
          if (good && cand.titleEn && cand.titleKo) break;
        }
        if (!best) { await fail(it, 'ai_bad_output'); continue; }
        const { titleEn, titleKo } = best;
        let translation = best.translation;
        if (!best.verdict.ok && onlyTermsFailed(best.verdict)) {
          // 용어만 어긋나면 번역은 쓸 만하다 — 원문으로 바꾸지 않고 그대로 게시하고 사람에게 용어 확인을 맡긴다.
          //   사유는 게시되는 이 번역에 대한 것만 적는다(다른 시도의 숫자 불일치 등은 이 번역과 무관하다) + 재생성 호출 실패 여부.
          needsReview = true;
          reviewAction = 'ai';
          reviewReason = reviewReasonText(['terms', ...(allReasons.has('retry_error') ? ['retry_error' as const] : [])], best.verdict.target);
        } else if (!best.verdict.ok) {
          // 재생성까지 통과하지 못하면(숫자 불일치 · 번역 안 됨) 번역 칸에 원문을 넣고 사람에게 확인을 맡긴다
          translation = body;
          needsReview = true;
          reviewAction = 'source';
          // 번역 칸이 원문이라 용어 사유는 뜻이 없다 — 숫자·번역 안 됨 등만 적는다
          reviewReason = reviewReasonText([...best.verdict.reasons, ...allReasons].filter((x) => x !== 'terms'), best.verdict.target);
        }
        fields = placeByLanguage({ srcLang, source: body, translation, titleEn, titleKo });
      }

      // (c) 제목 중복(대소문자 무시) · slug
      // 글 제목(대소문자 무시)과 페이지 <title>(EN·KO 모두) 둘 다 겹치지 않게 — EN 을 먼저 정하고 그 페이지 제목도 막은 뒤 KO
      const title = pickTitle(fields.title, takenEn, takenPages, w.enMonth, false);
      takenPages.add(blogPageTitle(title, false));
      const title_ko = pickTitle(fields.title_ko, takenKo, takenPages, w.koMonth, true);
      takenPages.add(blogPageTitle(title_ko, true));
      takenEn.add(title.toLowerCase()); takenKo.add(title_ko.toLowerCase());
      const base = slugBase(title);
      let slug = uniqueSlug(base, takenSlugs);
      if (token) {
        let free: boolean | null | 'auth' = null;
        for (let i = 0; i < 3; i++) {
          const exists = await pathExists(token, sub, `${BLOG_DIR}/${slug}.json`);
          if (exists === null || exists === 'auth') { free = exists; break; }
          if (!exists) { free = true; break; }
          takenSlugs.add(slug);
          slug = uniqueSlug(base, takenSlugs);
        }
        // GitHub 쪽 문제(토큰 거부·장애)는 글 탓이 아니므로 시도 횟수를 세지 않는다 — 알림은 매번 간다
        if (free === 'auth') { tokenRejected = true; await fail(it, 'github_token_rejected', { count: false }); continue; }
        if (free !== true) { await fail(it, 'github_path_check_failed', { count: false }); continue; }
      }
      takenSlugs.add(slug);
      if (!SLUG_RE.test(slug)) { await fail(it, 'bad_slug', { final: true }); continue; }

      // (d) 요약 · 검색 설명 60자
      const exEn = ensureMetaDescription({ title, excerpt: excerptOf(fields.body), body: fields.body, isKo: false, date });
      const exKo = ensureMetaDescription({ title: title_ko, excerpt: excerptOf(fields.body_ko), body: fields.body_ko, isKo: true, date });
      if (!exEn.ok || !exKo.ok) { await fail(it, 'meta_description_too_short', { final: true }); continue; }

      // (e) JSON → 스키마 → 금지 문자열
      const obj = buildPostObject({
        urn: it.urn, ts: it.ts, title, title_ko,
        body: fields.body, body_ko: fields.body_ko, excerpt: exEn.excerpt, excerpt_ko: exKo.excerpt,
      });
      if (!blogSchema.safeParse(obj).success) { await fail(it, 'schema_invalid', { final: true }); continue; }
      const content = serializePost(obj);
      const guard = contentGuardViolations(content);
      if (guard.length) { await fail(it, `forbidden_text:${guard.join(',')}`, { final: true }); continue; }

      ready.push({ item: it, slug, path: `${BLOG_DIR}/${slug}.json`, content, obj, title, title_ko, check: check.result === 'verified' ? 'verified' : `blocked:${check.reason}`, needsReview, reviewReason, reviewAction, memory });
    } catch (e) {
      const err = e as { quota?: boolean; ai?: boolean; name?: string };
      if (err?.quota) { aiStopped = true; await fail(it, 'ai_quota', { count: false }); }
      else if (err?.ai) await fail(it, `ai_error:${(err as { code?: string }).code ?? 'Error'}`);
      else { console.error('[linkedin-ingest] 처리 오류:', err?.name ?? 'Error', it.urn); await fail(it, 'unexpected_error'); }
    }
  }

  if (!ready.length) {
    await notify({ dry, published: [], failures, review: [] });
    return finish(summary, sub);
  }

  // ── 시험 모드: 커밋·D1·알림 없이 JSON 을 돌려준다 ──
  if (dry) {
    summary.drafts = ready.map((r) => ({ path: r.path, json: r.obj, check: r.check, needsReview: r.needsReview, reviewReason: r.reviewReason, reviewAction: r.reviewAction, memory: r.memory }));
    // 번역 확인 필요 여부를 응답에도 남긴다 — 알림이 안 가도 Make 쪽 응답에서 보인다
    for (const r of ready) summary.processed.push({ urn: r.item.urn, slug: r.slug, status: 'dry_run', title: r.title, title_ko: r.title_ko, needsReview: r.needsReview, reviewReason: r.reviewReason, reviewAction: r.reviewAction });
    return finish(summary, sub);
  }

  // ── 커밋 직전 표시(slug 를 남겨 둔다 — 커밋 뒤 끊겨도 다음 요청이 저장소에서 찾아 게시로 기록한다) ──
  try {
    const now0 = new Date().toISOString();
    for (const r of ready) {
      await d!.prepare(`UPDATE linkedin_posts SET slug = ?2, title = ?3, title_ko = ?4, last_error = 'committing', updated_at = ?5 WHERE urn = ?1`)
        .bind(r.item.urn, r.slug, r.title, r.title_ko, now0).run();
    }
  } catch (e) {
    console.error('[linkedin-ingest] 커밋 직전 표시 실패:', (e as Error)?.name ?? 'Error');
    for (const r of ready) await fail(r.item, 'd1_mark_failed', { count: false });
    await notify({ dry, published: [], failures, review: [] });
    return finish(summary, sub);
  }

  // ── GitHub 한 커밋 ──
  const msg = `blog(auto): LinkedIn 글 ${ready.length}건 자동 게시 — ${ready.map((r) => r.slug).join(', ')}\n\n${ready.map((r) => `- ${r.slug}: ${postUrlOf(r.item.urn)}${r.needsReview ? ` — 번역 확인 필요[${r.reviewAction === 'ai' ? 'AI 번역 유지' : '원문 삽입'}](${r.reviewReason})` : ''}`).join('\n')}`;
  const c = await commitFiles(token, sub, ready.map((r) => ({ path: r.path, content: r.content })), msg);
  if (!c.ok) {
    console.error('[linkedin-ingest] GitHub 커밋 실패:', c.error);
    for (const r of ready) await fail(r.item, `github_commit_failed:${c.error}`, { count: false });
    await notify({ dry, published: [], failures, review: [] });
    return finish(summary, sub);
  }
  summary.commit = c.sha;

  // ── D1 게시 기록(실패하면 한 번 더) ──
  for (const r of ready) {
    const rec = { urn: r.item.urn, ts: r.item.ts, slug: r.slug, title: r.title, title_ko: r.title_ko, sha: c.sha };
    if (!(await recordPublished(d!, rec)) && !(await recordPublished(d!, rec))) {
      // 커밋은 됐으니 게시는 성공 — 'committing' 표시와 slug 가 남아 있으면 다음 요청이 저장소에서 찾아 기록하고,
      //   배포 뒤에는 번들 목록이 중복을 막는다. 알림에 남긴다.
      summary.errors.push({ urn: r.item.urn, reason: 'd1_publish_record_failed' });
      failures.push({ urn: r.item.urn, reason: 'd1_publish_record_failed(게시는 됨 — 다음 요청이 저장소에서 확인해 기록)', attempts: null, final: false });
    }
    summary.processed.push({ urn: r.item.urn, slug: r.slug, status: 'published', title: r.title, title_ko: r.title_ko, needsReview: r.needsReview, reviewReason: r.reviewReason, reviewAction: r.reviewAction });
  }
  await notify({ dry, published: ready, failures, review: ready.filter((r) => r.needsReview) });
  return finish(summary, sub);

  // ── 알림(구글챗 'linkedin' 채널 — 시험 모드에서는 보내지 않는다) ──
  async function notify(p: { dry: boolean; published: Ready[]; failures: typeof failures; review: Ready[] }) {
    if (p.dry) return;
    // 커밋한 실행이면 그 커밋의 스레드로 — Cloudflare 빌드 결과 알림(scripts/ci-run.mjs)이 같은 키로 답글을 단다(lib/chat-thread.js)
    const threadKey = chatThreadKey(summary.commit);
    const send = async (text: string, ref: string) => {
      sub.n++; // 웹훅 대체 전송이 있으면 실제 fetch 는 더 많을 수 있다(최대 3곳)
      const r = await sendChat(text, { tag: 'linkedin', ref, channel: 'linkedin', threadKey });
      summary.notified.push({ ref, sent: r.sent, reason: r.reason });
      if (!r.sent) console.error(`[linkedin-ingest] 알림 전송 안 됨(${ref}): ${r.reason}`);
    };
    if (p.published.length) {
      const lines = p.published.map((r) => [
        `• ${r.title_ko}`,
        `  ${koPageUrl(r.slug)}`,
        `  원문: ${postUrlOf(r.item.urn)}`,
        ...(r.check.startsWith('blocked') ? [`  ⚠️ LinkedIn 대조 불가(${r.check.slice(8)}) — 원문과 같은 글인지 직접 확인해 주세요`] : []),
      ].join('\n'));
      await send(`📰 LinkedIn 글 자동 게시 — ${p.published.length}건 (배포 반영까지 몇 분 걸립니다)\n${lines.join('\n')}`, p.published.map((r) => r.slug).join(','));
    }
    if (p.review.length) {
      // 사유는 글마다(숫자 불일치 / 번역 안 됨 / 용어) — lib/linkedin-ingest.js reviewReasonText
      //   처리도 글마다 다르다: 숫자 불일치·번역 안 됨은 번역 칸에 원문 · 용어만 어긋나면 AI 번역을 그대로 게시
      const action = (r: Ready) => (r.reviewAction === 'ai'
        ? 'AI 번역을 그대로 게시했습니다 — 용어만 고쳐 주세요'
        : '번역 칸에 원문을 그대로 넣었습니다 — 번역을 고쳐 주세요');
      await send(`⚠️ 번역 확인 필요 — ${p.review.length}건\n재생성까지 번역 검사를 통과하지 못했습니다. Keystatic 에서 확인해 주세요.\n${p.review.map((r) => `• ${r.title_ko}\n  사유: ${r.reviewReason ?? '번역 확인 필요'}\n  처리: ${action(r)}\n  ${koPageUrl(r.slug)}`).join('\n')}`, 'review');
    }
    if (p.failures.length) {
      await send(`❌ LinkedIn 자동 게시 실패 — ${p.failures.length}건\n${p.failures.map((f) => `• ${f.urn}\n  원인: ${f.reason}${f.attempts != null ? ` · 시도 ${f.attempts}/${MAX_ATTEMPTS}` : ''}${f.final ? ' · 자동 재시도 멈춤(failed)' : ' · 다음 요청 때 다시 시도'}`).join('\n')}`, 'failed');
    }
  }
}

/**
 * Workers AI 호출. gpt-oss 는 바인딩에서 Responses 형식(instructions·input)을 받는다.
 * 무료 한도 초과면 그대로 멈추고(ai_quota), 그 밖의 오류면 chat 형식(messages)으로 한 번 더 시도한다(모델 교체 대비).
 */
async function runAi(ai: AiBinding, req: ReturnType<typeof buildAiRequest>): Promise<unknown> {
  try {
    return await ai.run(AI_MODEL, req);
  } catch (e) {
    if (isAiQuotaError(e)) throw Object.assign(new Error('ai_quota'), { quota: true });
    console.warn('[linkedin-ingest] AI 호출 실패(Responses 형식) — messages 형식으로 다시:', aiErrorCode(e));
  }
  try {
    // messages 형식은 문서에 추출 옵션(temperature·seed·max_tokens)이 있다 — 근거는 lib/linkedin-ingest.js AI_CHAT_OPTIONS
    const r = await ai.run(AI_MODEL, { messages: [{ role: 'system', content: req.instructions }, { role: 'user', content: req.input }], ...AI_CHAT_OPTIONS });
    // 토큰 상한에 걸려 잘린 답은 JSON 이 깨져 '응답 깨짐'으로 보인다 — 진짜 원인을 로그에 남긴다
    if ((r as { choices?: { finish_reason?: unknown }[] } | null)?.choices?.[0]?.finish_reason === 'length') console.warn(`[linkedin-ingest] AI 답이 max_tokens(${AI_CHAT_OPTIONS.max_tokens})에서 잘림(messages 형식)`);
    return r;
  } catch (e) {
    if (isAiQuotaError(e)) throw Object.assign(new Error('ai_quota'), { quota: true });
    const code = aiErrorCode(e);
    console.error('[linkedin-ingest] AI 호출 실패:', code);
    throw Object.assign(new Error('ai_error'), { ai: true, code });
  }
}

/** D1 에 게시 완료로 기록. 성공하면 true. */
async function recordPublished(d: D1, r: { urn: string; ts: number; slug: string; title: string | null; title_ko: string | null; sha: string | null }): Promise<boolean> {
  try {
    const now = new Date().toISOString();
    await d.prepare(
      `INSERT INTO linkedin_posts (urn, ts_ms, status, slug, title, title_ko, attempts, last_error, commit_sha, created_at, updated_at)
         VALUES (?1, ?2, 'published', ?3, ?4, ?5, 0, NULL, ?6, ?7, ?7)
       ON CONFLICT(urn) DO UPDATE SET status = 'published', slug = ?3, title = ?4, title_ko = ?5, last_error = NULL,
         commit_sha = COALESCE(?6, linkedin_posts.commit_sha), updated_at = ?7`,
    ).bind(r.urn, r.ts, r.slug, r.title, r.title_ko, r.sha, now).run();
    return true;
  } catch (e) {
    console.error('[linkedin-ingest] D1 게시 기록 실패:', (e as Error)?.name ?? 'Error', r.urn);
    return false;
  }
}

function finish<T extends { subrequests: number }>(summary: T, sub: SubCounter): T {
  summary.subrequests = sub.n;
  return summary;
}

/** LinkedIn 공개 임베드를 받아 대조한다(로그인 없이 · 8초). */
async function embedCheck(urn: string, body: string, sub: SubCounter) {
  sub.n++;
  try {
    const res = await fetch(embedCheckUrlOf(urn), {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; VanaMBlogIngest/1.0; +https://vanam.co.kr)', Accept: 'text/html' },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });
    let html = '';
    if (res.status === 200) html = await res.text();
    else await res.body?.cancel();
    return classifyEmbedCheck({ status: res.status, finalUrl: res.url, html }, body);
  } catch (e) {
    const name = (e as { name?: unknown } | null)?.name;
    return classifyEmbedCheck({ error: name === 'TimeoutError' ? 'timeout' : 'fetch_error' }, body);
  }
}
