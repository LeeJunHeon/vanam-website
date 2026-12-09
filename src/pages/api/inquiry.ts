import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { db, newId, nowIso, nowKst } from '../../lib/db';
import { rateLimit, tooMany } from '../../lib/rate-limit';
import { verifyTurnstile } from '../../lib/turnstile';
// 이메일 규칙 — 화면(견적·문의 폼)과 같은 파일을 쓴다(한쪽만 다르면 고객이 원인 모를 실패를 본다 · 10-12)
import { isEmail } from '../../lib/email-rule.js';
import { getRate, pickWaitUntil } from '../../lib/fx';
// 견적 폼 선택지·검증은 폼과 같은 파일에서 가져온다(서버가 별도 목록을 들면 조용히 어긋난다).
import { validateQuoteDetails } from '../../lib/quote-fields.js';
import { buildInquiryChatText, buildEstimateChatLine } from '../../lib/chat-message.js';
// 접수 시 자동 견적(운영 스위치 '자동 견적'이 켜졌을 때만) — 실패해도 접수·알림은 그대로 진행한다.
import { computeQuote } from '../../lib/quote-engine.js';
import { formFromDetails, buildAutoRevision, defaultDocInfo, contactFor } from '../../lib/quote-revision.js';
import { manualLabelAdmin } from '../../lib/quote-customer.js';
import { loadPriceDbCached, latestImport } from '../../lib/price-db';
import { quoteAutoEnabled } from '../../lib/quote-auto';
import { insertRevision } from '../../lib/quote-store';
// 운영 설정 — 자동 견적 판정 한도 · 회신 기한(응답의 replyDays — 화면 안내 "영업일 기준 N일")
import { readSiteSettings } from '../../lib/site-settings-db';
import { quoteLimitsOf, mailTokenOf } from '../../lib/site-settings.js';
// 요청의 실행 위치(Cloudflare 위치 코드) — 메일 실패 로그·기록에 남긴다(읽지 못하면 빈 값 · 접수에는 영향 없음)
import { requestColo } from '../../lib/cf-colo.js';
import companyInfo from '../../data/company.json';
// 구글챗은 이 통로로만 보낸다 — Cloudflare main 빌드가 아니면 코드에서 차단된다.
import { sendChat } from '../../lib/chat-send';
// 공정 견적 요청의 접수 확인 메일(hello@ → 고객) — 테스트 빌드는 @vanam.co.kr 주소로만 나간다(mail-send.ts).
import { runQuoteAck, ackPlanned } from '../../lib/quote-ack-run';
// 담당자 알림 메일(접수 내용 전문 → 비밀값 INQUIRY_NOTIFY_TO) — 운영 빌드만 · 예외를 던지지 않는다.
import { runStaffNotify } from '../../lib/staff-notify-run';
import { materialLabels } from '../../lib/material-value.js';

// 서버에서 온디맨드 실행 (정적 생성 금지)
export const prerender = false;

type Payload = Record<string, unknown>;

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const MAX = 2000; // 필드당 최대 길이 (남용 방지)
// 요청 본문(사람이 읽는 문장)과 구조화 사본의 상한 — 화면의 칸별 maxlength·공정 30단계 상한을 모두 채워도 넘지 않게 잡았다.
// ⚠️ 넘으면 **자르지 않고 거절한다**(too_long). 예전에는 2000자·8000자에서 조용히 잘려
//    알림·관리자에는 잘린 글이, 구조화 사본은 깨진 JSON 이 저장됐는데 고객 화면은 '접수 완료'였다(10-12 점검).
const MAX_DETAILS = 12000;
const MAX_DETAILS_JSON = 24000;

/** 접수 순간 고객 화면에 떠 있던 예상 합계(참고용) — 0 이상 100억 이하 정수만 받는다. */
const seenKrw = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= 10_000_000_000 ? n : null;
};

const json = (body: object, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

export const POST: APIRoute = async ({ request, locals }) => {
  let body: Payload;
  try {
    body = (await request.json()) as Payload;
  } catch {
    return json({ ok: false, error: 'invalid_json' }, 400);
  }

  // 1) 허니팟: 봇이 채웠으면 조용히 성공 응답 (알림은 보내지 않음)
  //    신·구 이름을 모두 검사한다 — 배포 시차 동안 양쪽 폼이 공존할 수 있다.
  if (str(body.vanam_hp_note) !== '' || str(body.vanam_hp_email) !== '') {
    return json({ ok: true, delivered: false, spam: true });
  }

  // 1-2) 레이트리밋: IP당 10분에 5회. (허니팟 통과 후에 센다 —
  //      봇은 위에서 조용히 걸러지므로, 여기서는 실제 사람의 반복 제출만 카운트된다)
  const rl = await rateLimit(await db(), 'inquiry', request);
  if (!rl.ok) return tooMany(rl.retryAfterSec);

  // 1-3) Turnstile 캡챠 검증. (허니팟 통과 후 — 봇은 위에서 걸러지고 사람만 검증)
  //      키 미설정/네트워크 오류면 통과(가용성 우선), 토큰 없음/무효면 차단.
  const ts = await verifyTurnstile(str(body['cf-turnstile-response']), request);
  if (!ts.ok) return json({ ok: false, error: 'captcha_failed' }, 400);

  // 2) 공통 필수: 담당자명 · 이메일 · 개인정보 동의
  const type = str(body.type) === 'general' ? 'general' : 'quote';
  const name = str(body.name).slice(0, MAX);
  const email = str(body.email).slice(0, MAX);

  if (!name || !email || str(body.privacy) !== 'agreed') {
    return json({ ok: false, error: 'missing_required' }, 400);
  }
  if (!isEmail(email)) {
    return json({ ok: false, error: 'invalid_email' }, 400);
  }

  // 3) 유형별 필수
  //    견적(제품 상품에서만 접수) → 상품 + 소재
  //    기타 문의 → 문의 내용
  const material = str(body.material).slice(0, MAX);
  const message = str(body.message).slice(0, MAX);
  const product = str(body.product).slice(0, MAX);
  const productName = str(body.productName).slice(0, MAX) || product;
  if (type === 'quote' && !product) {
    return json({ ok: false, error: 'missing_product' }, 400);
  }
  if (type === 'quote' && !material) {
    return json({ ok: false, error: 'missing_material' }, 400);
  }
  if (type === 'general' && !message) {
    return json({ ok: false, error: 'missing_message' }, 400);
  }

  // 4) 선택 항목
  const phone = str(body.phone).slice(0, MAX);
  const company = str(body.company).slice(0, MAX);
  const locale = str(body.locale) === 'ko' ? 'ko' : 'en';
  const method = str(body.method).slice(0, MAX);
  const substrate = str(body.substrate).slice(0, MAX);
  // 12-09: 총 샘플 수량은 글자 입력('1X1cm 2개, 4인치 1장' — 폼 maxlength 100). 쓴 글자 그대로 둔다.
  const sampleCount = str(body.sampleCount).slice(0, 100);
  // 배송지(0214) — 전달 방식이 배송/택배일 때 폼에서 온다. details 에 합류시켜 챗·admin·D1 에 함께 남긴다.
  const details = str(body.details);
  if (details.length > MAX_DETAILS) return json({ ok: false, error: 'too_long' }, 400);
  // 조회 화면에서 보는 언어로 다시 그리기 위한 구조화 사본(라벨 붙이기 전의 값들).
  // ⚠️ 일반 필드 상한(2000자)을 쓰면 공정 12단계 + 분석 다수 + 긴 요청사항인 견적에서 잘려
  //    JSON 이 깨진다. 깨지면 조용히 기존 문장으로 되돌아가 기능만 못 쓰게 된다.
  //    이미 각 항목이 폼에서 제한된 값들을 모아 담은 것이라 상한을 따로 넉넉히 준다.
  let detailsJson = str(body.detailsJson);
  if (detailsJson.length > MAX_DETAILS_JSON) return json({ ok: false, error: 'too_long' }, 400);

  // 4-1) 구조화 사본의 허용값 검증 (0910c)
  //   전달 방식(delivery)이 폼 선택지 밖이거나, 박막 증착 '있음'인데 내용이 비어 있으면 막는다.
  //   ⚠️ 확실히 틀린 것만 막는다 — 파싱 실패·필드 없음은 통과시킨다(옛 클라이언트가 캐시된 폼으로
  //      제출하는 배포 시차 구간에서 고객 견적을 통째로 잃는 쪽이 훨씬 나쁘다).
  {
    const v = validateQuoteDetails(detailsJson);
    if (!v.ok) return json({ ok: false, error: v.error }, 400);
  }

  // ── 웨이퍼 문의(0829) ────────────────────────────────────
  // 웨이퍼 상세의 '대량 주문·국내 구매' 링크에서 넘어오면 product/qty/dicing 이 함께 온다.
  // ⚠️ 다이싱 **비용은 브라우저가 보낸 값을 쓰지 않는다** — 여기서 웨이퍼 컬렉션을 읽어 정한다.
  //    (주문 금액과 같은 원칙. 문의는 결제가 아니지만 담당자가 이 숫자로 회신한다)
  let waferLine = '';
  let waferQty = '';
  if (product) {
    const w = (await getCollection('wafers')).find(
      (x) => x.id === product && x.data.published !== false,
    );
    if (w) {
      const feeRaw = (w.data as Record<string, unknown>).dicingFeeKrw;
      const fee = typeof feeRaw === 'number' && feeRaw > 0 ? Math.round(feeRaw) : 0;
      const unit = typeof w.data.priceKrw === 'number' && w.data.priceKrw > 0 ? Math.round(w.data.priceKrw) : 0;
      const qty = Math.max(1, Math.min(99, parseInt(str(body.qty) || '1', 10) || 1));
      const dicing = (body.dicing === true || str(body.dicing) === '1') && fee > 0;
      // 예상 합계도 서버가 다시 계산한다 — 화면이 보낸 금액은 어디서도 쓰지 않는다.
      //   (박스 단가 + 다이싱을 골랐다면 박스당 다이싱 비용) × 박스 수
      const totalKrw = (unit + (dicing ? fee : 0)) * qty;
      const nameKo = w.data.name;
      waferQty = String(qty);

      // 환율은 주문 알림과 같은 출처(저장된 라이브 환율)를 쓴다. 실패하면 ≈ 부분만 뺀다.
      let usdNote = '';
      if (totalKrw > 0) {
        try {
          const fx = await getRate(await db(), pickWaitUntil(locals));
          if (fx.rate > 0) {
            const usd = Math.round((totalKrw / fx.rate) * 100) / 100;
            usdNote = ` (≈ $${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · 환율 ${Math.round(fx.rate).toLocaleString('ko-KR')})`;
          }
        } catch (e) {
          console.error('[inquiry] 환율 조회 실패 — 예상 합계의 달러 환산을 생략합니다:', e);
        }
      }

      waferLine =
        `상품: ${nameKo} (${product}) × ${qty}박스` +
        ` · 다이싱: ${dicing ? `필요 (+₩${fee.toLocaleString('ko-KR')}/박스 × ${qty})` : '불필요'}` +
        (totalKrw > 0 ? ` · 예상 합계 ₩${totalKrw.toLocaleString('ko-KR')}${usdNote}` : '');

      // 조회·관리자 화면이 '보는 언어'로 다시 그릴 수 있게 구조화 사본을 남긴다.
      // 금액(unitKrw·totalKrw)도 함께 굳혀 두어야 나중에 단가표가 바뀌어도
      // 고객이 문의 시점에 본 숫자가 그대로 남는다.
      // 폼이 보낸 detailsJson 이 이미 있으면(견적 폼) 그쪽을 덮지 않는다.
      if (!detailsJson) {
        detailsJson = JSON.stringify({
          wafer: { sku: product, qty, dicing, dicingFeeKrw: fee, unitKrw: unit, totalKrw },
        });
      }
    }
  }

  // 접수번호 — 알림과 DB, 관리자 화면에서 같은 값을 쓴다
  const id = newId('INQ');
  const who = `담당: ${name}${company ? ` (${company})` : ''} · ${email}${phone ? ` · ${phone}` : ''}`;
  const receivedKst = nowKst();
  const meta = `접수번호 ${id} · ${locale} · ${receivedKst} (KST)`;

  // 5) D1에 저장 — 알림을 놓쳐도 요청이 사라지지 않도록 남긴다.
  //    DB가 없거나(dev) 실패해도 알림은 나가야 하므로 예외를 삼킨다.
  let saved: Awaited<ReturnType<typeof db>> = null; // 접수 행이 실제로 저장된 DB (자동 견적은 이때만)
  let rowSaved = false; // 접수 행이 어떤 경로로든 저장됐는가(알림 실패 때 성공 응답 판정 — 예비 저장 경로 포함)
  let rowDb: Awaited<ReturnType<typeof db>> = null; // 접수 행이 저장된 DB(예비 저장 경로 포함) — 담당자 알림 메일 결과를 그 행에 남긴다
  try {
    const d = await db();
    if (d) {
      const base = [
        id, type, 'new', name, email, phone || null, company || null,
        message || null, product || null, productName || null,
        material || null, method || null, substrate || null, details || null,
        // quantity 는 웨이퍼 문의의 박스 수. 견적 폼에는 없는 항목이라 그때는 NULL 이다.
        waferQty || null,
        locale, nowIso(),
      ];
      // thickness·deadline 컬럼은 지금 폼에 없는 항목이라 더 이상 쓰지 않는다.
      // (컬럼 자체는 옛 데이터를 위해 남겨둔다 — 값은 NULL 이 된다)
      const COLS =
        `(id, type, status, name, email, phone, company, message,
          product_sku, product_name, material, method, substrate,
          details, quantity, locale, created_at`;
      const VALS = `VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?`;
      try {
        // details_json 컬럼이 있는 정상 경로
        await d
          .prepare(`INSERT INTO inquiries ${COLS}, details_json) ${VALS},?)`)
          .bind(...base, detailsJson || null)
          .run();
        saved = d;
        rowSaved = true;
        rowDb = d;
      } catch (colErr) {
        // ⚠️ 컬럼 추가(ALTER TABLE) 전에 배포되면 위 INSERT 가 실패한다.
        //    그때 그냥 던지면 **고객 견적이 통째로 사라진다.** 구조화 사본만 포기하고 접수는 반드시 남긴다.
        console.warn('[inquiry] details_json 컬럼 없음 — 구조화 사본 없이 저장합니다:', colErr);
        await d
          .prepare(`INSERT INTO inquiries ${COLS}) ${VALS})`)
          .bind(...base)
          .run();
        rowSaved = true;
        rowDb = d;
        // 구조화 사본이 저장되지 않았으니 자동 견적도 남기지 않는다(saved 는 null 로 둔다)
      }
    } else {
      console.warn('[inquiry] D1 미연결 — 알림만 발송합니다.');
    }
  } catch (e) {
    console.error('[inquiry] DB 저장 실패 (알림은 계속 진행):', e);
  }

  // 5-1) 접수 시 자동 견적 — 공정 견적 · 구조화 사본 저장됨 · 운영 스위치 켜짐(가격 DB 있음)일 때만.
  //      결과는 quote_revisions 에 개정 1로 남고, 담당자 알림에 한 줄이 붙는다.
  //      ⚠️ 여기서 무슨 일이 나도 접수 응답·알림은 그대로 진행한다. 로그에는 접수번호와 오류 종류만 남긴다.
  // 운영 설정(실패하면 기본값) — 자동 견적 한도와 응답의 회신 기한
  const siteSettings = await readSiteSettings(saved);
  let estimateLine: string | undefined;
  let quoteSaved = false; // 이번 접수로 개정이 저장됐는가 — 완료 페이지가 이때만 조회 API 를 부른다
  if (type === 'quote' && saved) {
    try {
      let dj: unknown = null;
      try { dj = detailsJson ? JSON.parse(detailsJson) : null; } catch { dj = null; }
      if (formFromDetails(dj, locale) && (await quoteAutoEnabled(saved))) {
        const priceDb = await loadPriceDbCached(saved);
        const today = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10); // 한국 날짜
        const info = defaultDocInfo({
          inquiry: { id, name, company, productName }, policy: priceDb.policy, today,
          contact: contactFor(locale, companyInfo.tel), locale,
        });
        const auto = buildAutoRevision({ details: dj, locale, priceDb, computeQuote, today, info, limits: quoteLimitsOf(siteSettings) });
        if (auto) {
          const seenTotal = seenKrw(body.estimateSeenKrw);
          const imp = await latestImport(saved);
          const r = await insertRevision(saved, id, 0, {
            source: 'auto', kind: auto.kind, total: auto.total,
            input: auto.input, result: auto.result, doc: auto.doc, manual: auto.manual,
            seenTotal, priceSha: imp?.source_sha256 ?? null,
          });
          if (r.ok) {
            quoteSaved = true;
            estimateLine = buildEstimateChatLine({
              kind: auto.kind, total: auto.total, seenTotal, manualAdmin: auto.manual.map(manualLabelAdmin),
            });
          } else {
            console.warn('[inquiry] 자동 견적 저장 충돌:', id);
          }
        }
      }
    } catch (e) {
      console.error('[inquiry] 자동 견적 실패 (접수·알림은 계속 진행):', id, (e as Error)?.name ?? 'Error');
    }
  }

  // 5-2) 접수 확인 메일 — 공정 견적 요청이 저장됐고, 고객에게 '접수됨'으로 응답하는 경우에만(일반 문의 제외).
  //      PDF 만들기·발송에 몇 초 걸리므로 응답 직전에 시작해 응답 뒤(waitUntil)에 끝낸다 — 고객 화면을 늦추지 않는다.
  //      고객 화면이 오류를 띄우는 경우(저장 실패 + 알림 실패 = 502)에는 보내지 않는다('접수됨' 메일과 어긋나지 않게).
  //      알림만 실패하고 저장은 된 경우는 성공 응답이라 보낸다(10-12). runQuoteAck 는 예외를 던지지 않고, 결과는 inquiries.ack_mail 에 남는다.
  const ackOrigin = new URL(request.url).origin;
  const ackVerified = ts.ok && !(ts as { skipped?: boolean }).skipped; // 보안 확인을 실제로 통과한 접수만(운영 빌드 자동 발송 조건)
  const colo = requestColo(request);
  const scheduleAck = () => {
    if (type !== 'quote' || !saved) return;
    const ack = runQuoteAck(saved, id, { by: 'auto', origin: ackOrigin, verified: ackVerified, colo }).catch(() => undefined);
    pickWaitUntil(locals)?.(ack); // waitUntil 이 없는 환경(드묾)에서는 기다리지 않는다 — 고객 응답이 우선
  };
  // 5-3) 담당자 알림 메일 — 고객에게 성공으로 응답하는 모든 경로(scheduleAck 와 같은 자리)에서, 그보다 먼저 시작한다(첨부 없는 가벼운 쪽).
  //      502 경로에서는 보내지 않는다. 받는 주소·발송 판정은 staff-notify-run.ts — 응답·확인 메일·구글챗과 독립(예외를 던지지 않는다).
  //      결과는 inquiries.staff_mail 에 남는다(접수 행이 저장된 경우만 — 관리자 화면에서 결과를 보고 다시 보낼 수 있다).
  const scheduleStaff = () => {
    const staff = runStaffNotify({
      type, id, receivedKst, locale, origin: ackOrigin,
      name, company, email, phone, productName, product, material: materialLabels(material), method, substrate, sampleCount,
      waferLine, details, estimateLine, message,
      // 셋째 인자 — 실행 위치 · 구글 인증 시도 횟수·대기(위에서 이미 읽은 운영 설정 — D1 을 다시 읽지 않는다)
    }, { d: rowDb, by: 'auto' }, { colo, token: mailTokenOf(siteSettings) }).catch(() => undefined);
    pickWaitUntil(locals)?.(staff);
  };
  // 응답의 ack — 확인 메일이 나갈 건인가(판정만). 완료 화면이 이때만 '접수 확인 메일을 보내드렸습니다'를 띄운다
  // (같은 주소 하루 상한·테스트 빌드의 고객 주소·설정 없음 등으로 안 나가는 건에 '보냈다'고 말하지 않게).
  const ackFlag = async (): Promise<boolean> =>
    type === 'quote' && saved ? ackPlanned(saved, id, email, { origin: ackOrigin, verified: ackVerified }) : false;

  // 알림 본문 조립은 lib/chat-message.js 의 순수 함수가 한다.
  // (인라인이던 시절에는 문구 확인을 위해 실제 채팅방으로 제출해 보는 수밖에 없었다)
  // 자동 견적이 없으면(스위치 꺼짐 등) estimateLine 이 undefined 라 본문은 이전과 바이트 단위로 같다.
  const text = buildInquiryChatText({
    type, productName, product, who, substrate, sampleCount, details, message, waferLine, meta, estimateLine,
  });

  // 6) Google Chat 알림 (chat-send.ts 가 유일한 발송 통로)
  //    - 빌드 차단·웹훅 미설정: 접수는 끝났으니 성공으로 응답한다(알림만 빠짐).
  //    - 전송 실패: **접수가 DB 에 저장됐으면 성공으로 응답한다**(알림만 빠짐 — 관리자 화면에는 있다).
  //      ⚠️ 10-12: 예전에는 저장이 끝난 뒤에도 502 를 돌려줘서, 고객은 '실패'를 보고 다시 보냈고
  //      보낼 때마다 같은 견적이 새 접수번호로 쌓이다 접수 횟수 제한(429)에 걸렸다. 접수 확인 메일도 안 나갔다.
  //    - 저장도 못 하고 알림도 못 보냈으면(어디에도 남지 않음) 502 — 폼이 다시 보내기·메일 안내를 띄운다.
  //    ⚠️ 로그에는 접수번호만 남는다. 본문(text)의 PII 는 남기지 않는다.
  const chat = await sendChat(text, { tag: 'inquiry', ref: id });
  if (chat.reason === 'blocked_build' || chat.reason === 'no_webhook') {
    const ack = await ackFlag();
    scheduleStaff();
    scheduleAck();
    return json({ ok: true, delivered: false, id, quote: quoteSaved, ack, replyDays: siteSettings.reply_business_days });
  }
  if (chat.reason === 'http_error' || chat.reason === 'fetch_error') {
    if (rowSaved) {
      console.error('[inquiry] 구글챗 알림 실패 — 접수는 저장됨(관리자 화면에서 확인):', id, chat.reason, chat.status ?? '');
      const ack = await ackFlag();
      scheduleStaff();
      scheduleAck();
      return json({ ok: true, delivered: false, id, quote: quoteSaved, ack, replyDays: siteSettings.reply_business_days });
    }
    return json({ ok: false, error: chat.reason === 'http_error' ? 'webhook_failed' : 'webhook_error' }, 502);
  }

  const ack = await ackFlag();
  scheduleStaff();
  scheduleAck();
  return json({ ok: true, delivered: true, type, id, quote: quoteSaved, ack, replyDays: siteSettings.reply_business_days });
};
