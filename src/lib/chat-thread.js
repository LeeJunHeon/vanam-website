// 구글챗 스레드 묶기 — Worker 알림(api/linkedin/ingest 의 "📰 LinkedIn 글 자동 게시")과 Cloudflare 빌드 결과 알림
//   (scripts/ci-run.mjs)이 같은 커밋이면 같은 스레드로 가게, 두 쪽이 같은 규칙으로 스레드 키를 만든다.
//
// 근거(Google Chat 웹훅 문서 — developers.google.com/workspace/chat/quickstart/webhooks, spaces.messages.create):
//   · 스레드 키는 요청 본문 thread.threadKey 에 넣는다(주소의 threadKey 쿼리는 deprecated).
//   · 주소에 messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD — 그 키의 스레드가 있으면 답글, 없으면 새 스레드.
//   · 스레드 키는 보내는 앱(웹훅)마다 따로일 수 있다 — 문서에 "다른 웹훅끼리 같은 키면 같은 스레드"라는 보장은 없다.
//     그래서 같은 스레드로 묶이려면 두 알림이 같은 웹훅(같은 채팅방·같은 웹훅 주소)으로 가야 한다. 다르면 각자 새 스레드가 된다.
//
// ⚠ .js 이고 다른 모듈을 import 하지 않는다(Worker·node 스크립트 공용). 웹훅 값은 인자로만 받고 로그·오류에 싣지 않는다.

export const REPLY_OPTION = 'REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD';

/** 커밋 해시 → 스레드 키(앞 12자). 해시 모양이 아니면 null(스레드 없이 보낸다). @param {unknown} sha */
export function chatThreadKey(sha) {
  const s = typeof sha === 'string' ? sha.trim().toLowerCase() : '';
  return /^[0-9a-f]{7,40}$/.test(s) ? `vanam-commit-${s.slice(0, 12)}` : null;
}

/**
 * 보낼 주소·본문. 스레드 키가 있으면 본문에 thread.threadKey, 주소에 messageReplyOption 을 붙인다
 * (주소의 기존 쿼리 key·token 은 건드리지 않고 뒤에 덧붙인다 — 다시 인코딩하지 않게).
 * @param {string} url @param {string} text @param {string | null | undefined} threadKey
 */
export function chatRequest(url, text, threadKey) {
  if (!threadKey) return { url, body: JSON.stringify({ text }) };
  return { url: `${url}${url.includes('?') ? '&' : '?'}messageReplyOption=${REPLY_OPTION}`, body: JSON.stringify({ text, thread: { threadKey } }) };
}
