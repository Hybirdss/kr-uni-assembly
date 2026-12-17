import type { Context, MiddlewareHandler } from "hono"
import { getCookie, setCookie } from "hono/cookie"
import { hmacSha256Hex, safeEqual } from "../lib/crypto"
import { recordSecurityEvent } from "../lib/monitor"
import { fail, type WorkerEnv } from "./geoblock"

function local(c: Context<WorkerEnv>) {
  const { hostname } = new URL(c.req.url)
  return c.env.ENVIRONMENT !== "production" && (hostname === "localhost" || hostname === "127.0.0.1")
}

export function sessionCookie(c: Context<WorkerEnv>, sid = "") {
  const secure = !local(c)
  setCookie(c, secure ? "__Host-admin_sid" : "admin_sid", sid, {
    httpOnly: true, secure, sameSite: "Strict", path: "/", maxAge: sid ? 1800 : 0,
  })
}

export const adminAuth: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  const sid = getCookie(c, "__Host-admin_sid") ?? (local(c) ? getCookie(c, "admin_sid") : undefined)
  if (!sid) {
    if (c.req.method !== "GET") await recordSecurityEvent(c, "ADMIN_SESSION_REJECTED", "critical", "missing-cookie")
    return fail(c, "UNAUTHORIZED", 401)
  }
  const [idHash, ipHash] = await Promise.all([
    hmacSha256Hex(c.env.SESSION_PEPPER, sid),
    hmacSha256Hex(c.env.HMAC_PEPPER, "ip:" + c.var.ip),
  ])
  const session = await c.env.DB.prepare(`
    SELECT 1 FROM admin_sessions WHERE id_hash = ? AND ip_hmac = ? AND revoked_at IS NULL AND expires_at > ?
  `).bind(idHash, ipHash, Date.now()).first()
  if (!session) {
    await recordSecurityEvent(c, "ADMIN_SESSION_REJECTED", "critical", "invalid-or-ip-mismatch")
    return fail(c, "UNAUTHORIZED", 401)
  }
  const csrfToken = await hmacSha256Hex(c.env.SESSION_PEPPER, "csrf:" + idHash)
  if (c.req.method !== "GET" && !await safeEqual(csrfToken, c.req.header("X-CSRF-Token") ?? "")) {
    await recordSecurityEvent(c, "ADMIN_SESSION_REJECTED", "critical", "invalid-csrf")
    return fail(c, "INVALID_CSRF", 403)
  }
  c.set("idHash", idHash)
  c.set("csrfToken", csrfToken)
  return next()
}
