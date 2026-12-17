import type { Context, MiddlewareHandler } from "hono"
import type { Env } from "../env"
import { recordSecurityEvent } from "../lib/monitor"

export type WorkerEnv = {
  Bindings: Env
  Variables: { parsedBody: unknown; ip: string; idHash: string; csrfToken: string }
}

type ErrorStatus = 400 | 401 | 403 | 404 | 405 | 409 | 413 | 415 | 422 | 429 | 500 | 503

export function fail(c: Context<WorkerEnv>, error: string, status: ErrorStatus, headers?: Record<string, string>) {
  return c.json({ ok: false, error }, status, headers)
}

function metadata(request: Request) {
  return (request as Request & { cf?: { country?: unknown } }).cf
}

export function localBypass(request: Request, env: Env) {
  const { hostname } = new URL(request.url)
  return env.ENVIRONMENT !== "production" && env.ALLOW_LOCAL_DEV_GEO_BYPASS === "1" &&
    (hostname === "127.0.0.1" || hostname === "localhost") && metadata(request) === undefined
}

export const geoblockMiddleware: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  const country = metadata(c.req.raw)?.country
  if (country === "KR" || localBypass(c.req.raw, c.env)) return next()
  await recordSecurityEvent(c, "GEO_BLOCKED", "warn", typeof country === "string" ? country : "UNKNOWN", false)
  return fail(c, "GEO_BLOCKED", 403, {
    "X-Geo-Block": "fail-closed",
    "Cache-Control": "no-store, max-age=0",
    "CDN-Cache-Control": "no-store",
    "Vary": "CF-IPCountry",
    "X-Content-Type-Options": "nosniff",
    "Pragma": "no-cache",
  })
}
