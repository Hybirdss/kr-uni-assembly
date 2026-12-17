import { Hono } from "hono"
import { IdentityError } from "../shared/identity"
import type { Env } from "./env"
import { kstDay } from "./lib/rate-limit"
import { fail, geoblockMiddleware, type WorkerEnv } from "./middleware/geoblock"
import { originGuardMiddleware } from "./middleware/origin-guard"
import { securityHeadersMiddleware } from "./middleware/security"
import { adminRoutes } from "./routes/admin"
import { publicRoutes } from "./routes/public"

export const app = new Hono<WorkerEnv>()
app.use("*", geoblockMiddleware)
app.use("*", securityHeadersMiddleware)
app.use("/api/*", originGuardMiddleware)
app.route("/", publicRoutes)
app.route("/", adminRoutes)
app.all("/api/*", c => fail(c, "NOT_FOUND", 404))
app.get("*", async c => {
  const url = new URL(c.req.url)
  if (url.pathname !== "/admin") return c.env.ASSETS.fetch(c.req.raw)
  url.pathname = "/admin.html"
  const result = await c.env.ASSETS.fetch(new Request(url, c.req.raw))
  return result.status >= 300 && result.status < 400 ? c.env.ASSETS.fetch(c.req.raw) : result
})
app.onError((error, c) =>
  error instanceof IdentityError ? fail(c, error.message, 422) : fail(c, "INTERNAL_ERROR", 500))

async function scheduled(controller: ScheduledController, env: Env) {
  const now = controller.scheduledTime
  await env.DB.batch([
    env.DB.prepare("DELETE FROM otp_challenges WHERE expires_at <= ?").bind(now),
    env.DB.prepare("DELETE FROM rate_limits WHERE expires_at <= ?").bind(now),
    env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at <= ? OR revoked_at IS NOT NULL").bind(now),
    env.DB.prepare("DELETE FROM daily_quotas WHERE day < ?").bind(kstDay(now - 7 * 86400000)),
    env.DB.prepare("DELETE FROM security_events WHERE created_at <= ?").bind(now - 30 * 86400000),
  ])
}

export default { fetch: app.fetch, scheduled }
