import type { Env } from "../env"

type Result = { ok: true } | { ok: false; upstreamError?: true }

export async function verifyTurnstile(env: Env, token: string, expectedAction: string, remoteIp: string): Promise<Result> {
  if (typeof token !== "string" || token.length < 10 || token.length > 2048 || !remoteIp || !env.TURNSTILE_SECRET_KEY) {
    return { ok: false }
  }
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      signal: AbortSignal.timeout(5000),
      redirect: "manual",
      body: new URLSearchParams({
        secret: env.TURNSTILE_SECRET_KEY, response: token, remoteip: remoteIp, idempotency_key: crypto.randomUUID(),
      }),
    })
    if (res.status >= 500) return { ok: false, upstreamError: true }
    if (!res.ok) return { ok: false }
    const data = await res.json<{ success?: unknown; hostname?: unknown; action?: unknown; challenge_ts?: unknown }>()
    const age = typeof data.challenge_ts === "string" ? Date.now() - Date.parse(data.challenge_ts) : NaN
    if (data.success === true && data.hostname === new URL(env.APP_ORIGIN).hostname &&
      data.action === expectedAction && age >= -5000 && age <= 180000) return { ok: true }
    return { ok: false }
  } catch {
    return { ok: false, upstreamError: true }
  }
}
