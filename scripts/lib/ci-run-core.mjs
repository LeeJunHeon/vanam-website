// scripts/ci-run.mjs 의 본체 — 단계 명령을 차례로 돌리고, main 의 Cloudflare 빌드면 결과를 구글챗으로 알린다.
// 바깥(프로세스 실행 · 네트워크 · 파일)은 모두 인자로 받는다 — scripts/test-ci-notify.mjs 가 가짜로 확인한다.
//
// 실행 규칙(npm 의 "a && b && c" 와 같게): 목록 순서대로 하나씩 · 첫 실패에서 멈춤 · 그 종료 코드를 그대로 돌려준다
//   (신호로 죽으면 1). 알림을 보내든 못 보내든 이 결과는 바뀌지 않는다.
import { notifyDecision, cleanWebhook, webhookSecrets, envSecrets, scrubSecrets, CI_WEBHOOK_VAR, errorTail, failureMessage, successMessage, unreflectedPosts, newlyPublishedPosts } from './ci-notify-lib.mjs';

/**
 * @typedef {{
 *   runStep: (cmd: string, o: { capture: boolean }) => Promise<{ code: number | null, output: string }>,
 *   post: (url: string, body: string) => Promise<{ ok: boolean, status?: number, error?: string }>,
 *   commit: () => { sha?: string, subject?: string },
 *   blogFiles: () => { slug: string, data: Record<string, any> }[],
 *   liveRecord: () => Promise<Record<string, unknown> | null>,
 *   targets: () => any,
 *   waitLive: () => Promise<boolean>,
 *   log: (s: string) => void,
 * }} Deps
 */

/**
 * @param {{ phase: string, steps: string[], env: Record<string, string | undefined>, deps: Deps }} o
 * @returns {Promise<{ code: number, failed?: { step: string, code: number | null }, notified?: 'failure' | 'success' | null }>}
 */
export async function runPhase({ phase, steps, env, deps }) {
  const { log } = deps;
  const decision = notifyDecision(env);
  log(`ci-run: ${phase} — 단계 ${steps.length}개 · 알림: ${decision.reason}`);
  const webhook = decision.enabled ? cleanWebhook(env[CI_WEBHOOK_VAR]) : '';

  for (const step of steps) {
    const r = await deps.runStep(step, { capture: decision.enabled });
    if (r.code === 0) continue;
    const code = typeof r.code === 'number' && r.code > 0 ? r.code : 1;
    log(`ci-run: ${phase} 실패 — ${step} (종료 코드 ${r.code ?? '신호'})`);
    let notified = null;
    if (decision.enabled) {
      notified = await safe(log, 'failure', async () => {
        const c = deps.commit();
        const live = await deps.liveRecord().catch(() => null);
        const secrets = [...webhookSecrets(webhook), ...envSecrets(env)];
        const text = failureMessage({ phase, step: scrubSecrets(step, secrets), code: r.code, tail: errorTail(r.output, { secrets }), sha: c.sha, subject: c.subject, unreflected: unreflectedPosts(live, deps.blogFiles()) });
        return (await send(deps, webhook, text)) ? 'failure' : null;
      });
    }
    return { code, failed: { step, code: r.code }, notified };
  }

  // 성공 — 배포 단계가 끝났고 새 블로그 글이 처음 실렸을 때만, 라이브가 이번 빌드인 것을 확인한 뒤
  let notified = null;
  if (decision.enabled && phase === 'deploy') {
    notified = await safe(log, 'success', async () => {
      const posts = newlyPublishedPosts(deps.targets(), deps.blogFiles());
      if (posts === null) { log('ci-run: 새 글 판정 못함(지난 배포 기록과 비교하지 못한 빌드) — 성공 알림 안 보냄'); return null; }
      if (!posts.length) { log('ci-run: 이번 배포에 새 블로그 글 없음 — 성공 알림 안 보냄'); return null; }
      if (!(await deps.waitLive())) { log(`ci-run: 라이브가 이번 빌드로 바뀐 것을 확인하지 못함 — 성공 알림 안 보냄(새 글 ${posts.length}건)`); return null; }
      const c = deps.commit();
      return (await send(deps, webhook, successMessage({ posts, sha: c.sha, subject: c.subject }))) ? 'success' : null;
    });
  }
  return { code: 0, notified };
}

/** 알림 과정의 어떤 오류도 빌드 결과를 바꾸지 않는다 — 이름만 남긴다. */
async function safe(log, what, fn) {
  try { return await fn(); } catch (e) { log(`ci-run: ${what} 알림 준비 실패 — ${e?.name ?? 'Error'} (빌드 결과는 그대로)`); return null; }
}

/** 보내기 — 결과(HTTP 상태·오류 이름)만 남긴다. 주소·본문은 남기지 않는다. */
async function send(deps, webhook, text) {
  // 스레드 없이 일반 새 메시지로(본문은 text 하나 · 주소는 웹훅 그대로) — 2026-12-17 결정: 답장으로 묶지 않는다
  const r = await deps.post(webhook, JSON.stringify({ text })).catch((e) => ({ ok: false, error: e?.name ?? 'Error' }));
  deps.log(`ci-run: 구글챗 알림 ${r.ok ? '보냄' : '못 보냄'}${r.status ? ` (HTTP ${r.status})` : ''}${r.error ? ` (${r.error})` : ''}`);
  return r.ok;
}
