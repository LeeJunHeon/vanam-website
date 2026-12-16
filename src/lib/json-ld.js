// JSON-LD(<script type="application/ld+json">) 출력용 직렬화.
//
// JSON.stringify 는 '<' 를 그대로 두므로 값에 "</script>" 나 "<!--" 가 있으면 script 블록이 일찍 닫힌다(저장형 XSS).
// 블로그 제목은 이제 LinkedIn 자동 게시(AI 가 쓴 제목)로도 들어오므로 블로그 쪽 JSON-LD 는 이걸 쓴다.
// '<' '>' 만 \u003c \u003e 로 바꾼다 — JSON 으로 읽으면 같은 값이고, 꺾쇠가 없는 기존 글의 출력은 한 글자도 바뀌지 않는다.

/** @param {unknown} value */
export function jsonLdString(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}
