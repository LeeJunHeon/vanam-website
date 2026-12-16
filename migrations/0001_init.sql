-- VANAM 주문·견적 데이터베이스 (Cloudflare D1 / SQLite)
-- 금액은 모두 원(KRW) 정수. 부가세 포함가.
--
-- ⚠️ 정합 규칙(0249): 이 파일의 테이블·컬럼 집합은 src/lib/db.ts 의
--    SCHEMA ∪ MIGRATIONS(런타임 스키마)와 항상 완전히 일치해야 한다.
--    scripts/check-schema.mjs 가 npm run verify 에서 이를 강제한다.

-- ── 문의 · 견적 ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS inquiries (
  id            TEXT PRIMARY KEY,              -- INQ-20260713-A1B2
  type          TEXT NOT NULL,                 -- general | quote
  status        TEXT NOT NULL DEFAULT 'new',   -- new | quoted | replied | closed
  name          TEXT NOT NULL,
  email         TEXT NOT NULL,
  phone         TEXT,
  company       TEXT,
  message       TEXT,                          -- 일반 문의 내용
  product_sku   TEXT,                          -- 견적: 대상 상품
  product_name  TEXT,
  material      TEXT,
  method        TEXT,
  substrate     TEXT,
  thickness     TEXT,
  quantity      TEXT,
  deadline      TEXT,
  details       TEXT,
  details_json     TEXT,           -- 폼 원본 구조(JSON) — 완료/조회/견적서 재구성용 (0249)
  quoted_amount INTEGER,                       -- 관리자가 책정한 견적 금액
  quote_note    TEXT,                          -- 견적 메모 (고객에게 보낼 설명)
  quote_bank    TEXT,                          -- 회신용 입금 계좌 (0249)
  -- 결제 연동 (런타임 MIGRATIONS 와 동일 집합 — 0249 정합화)
  quote_currency    TEXT,
  paypal_order_id   TEXT,
  paypal_capture_id TEXT,
  paid_at       TEXT,
  paid_usd      REAL,
  ack_mail      TEXT,                          -- 접수 확인 메일 결과(JSON) — 보냄/실패/안 보냄·사유·PDF·시각 (1001)
  staff_mail    TEXT,                          -- 담당자 알림 메일 결과(JSON) — 보냄/실패/안 보냄·사유·시각 (1126)
  locale        TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT
);

-- ── 주문 ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS orders (
  id            TEXT PRIMARY KEY,              -- ORD-20260713-A1B2
  status        TEXT NOT NULL DEFAULT 'pending',
                -- pending(결제대기) | paid(결제완료) | preparing(제작중)
                -- | shipped(발송) | done(완료) | cancelled(취소) | refunded(환불)
  amount        INTEGER NOT NULL,              -- 총 결제 금액 (서버 재계산)
  currency      TEXT NOT NULL DEFAULT 'KRW',

  buyer_name    TEXT NOT NULL,
  buyer_email   TEXT NOT NULL,
  buyer_phone   TEXT,
  buyer_company TEXT,

  needs_shipping INTEGER NOT NULL DEFAULT 1,   -- 실물 배송이 필요한 주문인가
  ship_name     TEXT,
  ship_phone    TEXT,
  ship_country  TEXT,                         -- ISO 2자리 (KR, US, DE …)
  ship_zip      TEXT,
  ship_addr1    TEXT,                         -- 주소 / Address line 1
  ship_addr2    TEXT,                         -- 상세 주소 / Address line 2
  ship_city     TEXT,                         -- 해외 전용 (국내는 주소에 포함)
  ship_state    TEXT,                         -- 해외 전용 (주/도)
  ship_memo     TEXT,
  ship_courier_acct TEXT,                     -- 착불 시 수령인의 택배사 계정 (FedEx/DHL 등)

  tax_invoice   INTEGER NOT NULL DEFAULT 0,    -- 세금계산서 요청(0/1)
  tax_biz_no    TEXT,                          -- 사업자등록번호
  tax_biz_name  TEXT,                          -- 상호
  tax_ceo       TEXT,                          -- 대표자
  tax_email     TEXT,                          -- 계산서 수신 이메일

  inquiry_id    TEXT,                          -- 견적에서 이어진 주문이면 연결
  agreed_terms  INTEGER NOT NULL DEFAULT 0,    -- 청약철회 제한 고지 동의(0/1)

  payment_key   TEXT,                          -- 토스 paymentKey
  payment_method TEXT,
  paid_at       TEXT,

  locale        TEXT,
  -- 운영·결제 확장 (런타임 MIGRATIONS 와 동일 집합 — 0249 정합화)
  desired_date  TEXT,
  order_note    TEXT,
  tracking_no   TEXT,
  tracking_courier TEXT,
  admin_memo    TEXT,
  pay_method    TEXT,
  amount_usd    REAL,
  paid_usd      REAL,
  paypal_order_id   TEXT,
  paypal_capture_id TEXT,
  chat_detail   TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT
);

-- ── 설정·캐시 (환율 등) ────────────────────────────────
CREATE TABLE IF NOT EXISTS settings (
  key           TEXT PRIMARY KEY,
  value         REAL NOT NULL,
  updated_at    TEXT NOT NULL,
  source        TEXT
);

-- ── 레이트리밋 (버킷:IP 별 시도 횟수 — rate-limit.ts 가 UPSERT 로 원자 관리) ──
CREATE TABLE IF NOT EXISTS rate_limits (
  key           TEXT PRIMARY KEY,
  hits          INTEGER NOT NULL,
  window_start  INTEGER NOT NULL
);

-- ── 주문 항목 ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS order_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id    TEXT NOT NULL,
  sku         TEXT NOT NULL,
  name        TEXT NOT NULL,
  unit_price  INTEGER NOT NULL,                -- 주문 시점 단가 (스냅샷)
  qty         INTEGER NOT NULL,
  subtotal    INTEGER NOT NULL,               -- (단가 + 다이싱 비용) × 수량
  -- 웨이퍼 다이싱 옵션 (런타임 MIGRATIONS 와 동일 집합 — 0829)
  dicing      INTEGER NOT NULL DEFAULT 0,     -- 다이싱을 골랐는가 (0/1)
  dicing_fee  INTEGER NOT NULL DEFAULT 0,     -- 주문 시점 박스당 다이싱 비용 (스냅샷)
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_inq_created   ON inquiries(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inq_status    ON inquiries(status);
CREATE INDEX IF NOT EXISTS idx_ord_created   ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ord_status    ON orders(status);
CREATE INDEX IF NOT EXISTS idx_items_order   ON order_items(order_id);

-- ── 견적 가격 DB (price_*) ─────────────────────────────
-- 구글 시트 견적 파일(V3_SHEET_*)의 DB 시트를 그대로 옮긴 원본 테이블.
-- scripts/price-db-import.mjs 가 엑셀에서 SQL 을 생성해 DELETE→INSERT 로 통째 갱신한다.
--
-- ⚠️ 빈 셀은 NULL 이다. 엑셀에서 '비움'과 0 은 뜻이 다르다
--    (loading_override_min 비움 = 장비 기본값, 0 = 0분 적용).
--    따라서 어떤 열에도 NOT NULL / DEFAULT 를 붙이지 않는다.
-- ⚠️ 숫자 열은 REAL. material_cost_per_nm 에 소수가 들어오고, INTEGER 면 원가가 어긋난다.

-- 가격 정책 (V3_가격정책). 값은 문자열로 보관하고 vtype 이 해석 방법을 알려준다.
CREATE TABLE IF NOT EXISTS price_policy (
  key         TEXT PRIMARY KEY,               -- policy_key
  value       TEXT,                           -- 원문 문자열 (숫자·불리언도 문자열로)
  vtype       TEXT,                           -- number | string | boolean
  applies_to  TEXT,
  notes       TEXT
);

-- 장비 (V3_장비DB)
CREATE TABLE IF NOT EXISTS price_equipment (
  equipment_id        TEXT PRIMARY KEY,
  equipment_name      TEXT,
  process_type        TEXT,                    -- Sputter | ALD …
  rate_per_min        REAL,                    -- 장비요율 원/min
  default_loading_min REAL,
  default_plasma_min  REAL,
  default_setup_min   REAL,
  active              INTEGER,                 -- 0/1
  notes               TEXT
);

-- 레시피 (V3_레시피DB)
CREATE TABLE IF NOT EXISTS price_recipe (
  recipe_id            TEXT PRIMARY KEY,
  material_name        TEXT,
  process_type         TEXT,
  equipment_id         TEXT,
  method               TEXT,                   -- DC Power | RF Power | Ozone …
  material_cost_per_nm REAL,
  growth_nm_per_min    REAL,
  default_temp_c       REAL,
  loading_override_min REAL,                   -- 비움이면 장비 기본값
  plasma_override_min  REAL,
  setup_override_min   REAL,
  legacy_min_charge    REAL,                   -- 옛 최소청구액 (현재 정책은 미적용)
  active               INTEGER,                -- 0/1
  verification_status  TEXT,
  supplier             TEXT,
  notes                TEXT
);

-- 상품 기판 (V3_상품기판DB)
CREATE TABLE IF NOT EXISTS price_substrate (
  catalog_id          TEXT PRIMARY KEY,
  item_name           TEXT,
  category            TEXT,
  unit                TEXT,
  cost_per_unit       REAL,                    -- 낱장 원가 (박막 원가에 포함)
  sale_price_per_unit REAL,
  units_per_pack      REAL,
  legacy_pack_price   REAL,
  size_inch           REAL,
  oxide_nm            REAL,
  supplier            TEXT,
  active              INTEGER,                 -- 0/1
  verification_status TEXT,
  notes               TEXT
);

-- 별칭 (V3_별칭DB). 같은 alias 가 장비 범위별로 여러 줄 있을 수 있어 PK 는 대리키.
CREATE TABLE IF NOT EXISTS price_alias (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type     TEXT,                        -- EQUIPMENT | RECIPE | UNIT
  alias           TEXT,
  equipment_scope TEXT,                        -- 같은 alias 를 장비별로 구분할 때
  canonical_id    TEXT,
  status          TEXT,
  notes           TEXT
);

-- 가져오기 이력. 어느 파일(해시)로 언제 어떤 규칙 버전을 넣었는지 남긴다.
CREATE TABLE IF NOT EXISTS price_import_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  imported_at   TEXT,
  source_file   TEXT,
  source_sha256 TEXT,
  rules_version TEXT,
  counts_json   TEXT
);

-- ── 견적 개정 (quote_revisions) ─────────────────────────
-- 문의 한 건의 견적 이력. 개정 번호(rev)는 문의별로 1,2,3… 올라간다.
-- 새 개정은 "기준 개정 + 1" 로 INSERT 한다. 두 곳이 동시에 저장하면 UNIQUE 위반으로 한쪽이 실패한다(낙관적 잠금).
-- ⚠️ 고객에게 나가는 금액은 doc_json 이 유일한 원천이다. input_json·result_json 은 원가가 들어 있는 내부 전용이다.
CREATE TABLE IF NOT EXISTS quote_revisions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  inquiry_id   TEXT NOT NULL,               -- inquiries.id
  rev          INTEGER NOT NULL,            -- 문의별 개정 번호 1,2,3…
  source       TEXT NOT NULL,               -- auto(접수 시 자동) | admin(담당자 저장)
  kind         TEXT NOT NULL,               -- estimate(금액 있음) | manual(담당자 확인 필요·금액 없음)
  total        INTEGER,                     -- 합계(부가세 포함·원). manual 이면 NULL
  input_json   TEXT,                        -- 엔진 입력 {items, layers} — 내부 전용
  result_json  TEXT,                        -- 엔진 결과(원가 내역 포함) — 내부 전용
  doc_json     TEXT,                        -- 고객용 견적서 데이터 — 고객에게 나가는 금액의 유일한 원천
  manual_json  TEXT,                        -- 담당자 확인 사유(구조화 항목 배열)
  seen_total   INTEGER,                     -- 접수 순간 고객 화면에 떠 있던 예상 합계(참고용·계산에 안 씀)
  price_sha    TEXT,                        -- 계산에 쓴 가격 DB(price_import_log.source_sha256)
  note         TEXT,                        -- 담당자 메모(내부)
  created_at   TEXT NOT NULL,
  UNIQUE (inquiry_id, rev)                  -- 이 UNIQUE 의 자동 인덱스가 (inquiry_id, rev) 조회를 맡는다(따로 인덱스 두지 않음)
);

-- ── 가격 DB 관리자 수정 기록 (price_edit_log) ───────────────
-- 관리자 화면(/admin/price)에서 한 행을 고치거나 더할 때마다 한 줄. 되돌리기는 before_json 으로 한다.
-- ⚠️ 원가 값이 들어 있다 — 관리자 화면 전용(고객 응답·로그·구글챗에 쓰지 않는다).
-- 행 삭제 기능은 없다(사용함/사용 안 함으로만 끈다).
CREATE TABLE IF NOT EXISTS price_edit_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  at           TEXT NOT NULL,               -- 저장 시각(UTC ISO)
  table_name   TEXT NOT NULL,               -- price_policy | price_equipment | price_recipe | price_substrate | price_alias
  row_key      TEXT NOT NULL,               -- 행 ID(별칭은 DB 번호)
  action       TEXT NOT NULL,               -- edit(수정) | add(추가) | revert(되돌림)
  cols_json    TEXT,                        -- 바뀐 열 이름 배열
  before_json  TEXT,                        -- 바뀌기 전 행(추가면 NULL)
  after_json   TEXT                         -- 바뀐 뒤 행
);

-- ── LinkedIn 글 자동 게시 기록 (linkedin_posts) ─────────────────
-- api/linkedin/ingest 가 쓴다. 글 하나(URN)당 한 줄. 게시된 글은 다음 요청에서 건너뛰고, 제목·slug 는 새 글 중복 판정에 쓴다.
-- 시도가 3회에 이르면 failed 로 바꾸고 자동 재시도를 멈춘다. 다시 시도하려면:
--   UPDATE linkedin_posts SET status = 'pending', attempts = 0 WHERE urn = 'urn:li:share:…';
CREATE TABLE IF NOT EXISTS linkedin_posts (
  urn          TEXT PRIMARY KEY,            -- urn:li:share|ugcPost|activity:번호
  ts_ms        INTEGER NOT NULL,            -- 작성 시각(번호 >> 22, ms)
  status       TEXT NOT NULL DEFAULT 'pending', -- pending | published | failed | skipped
  slug         TEXT,                        -- 게시된 파일 이름(src/content/blog/<slug>.json)
  title        TEXT,                        -- 영문 제목(게시된 글)
  title_ko     TEXT,                        -- 한글 제목(게시된 글)
  attempts     INTEGER NOT NULL DEFAULT 0,  -- 실패한 시도 횟수(AI 무료 한도 초과는 세지 않는다)
  last_error   TEXT,                        -- 마지막 실패 사유(코드 — 비밀값·본문 없음)
  commit_sha   TEXT,                        -- 게시 커밋
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
