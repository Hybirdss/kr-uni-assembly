import type { MiddlewareHandler } from "hono"
import type { Env } from "../env"
import { fail, localBypass, type WorkerEnv } from "../middleware/geoblock"
import { hmacSha256Hex } from "./crypto"
import { recordSecurityEvent } from "./monitor"

function expand(ip: string) {
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
    return ip.split(".").every(n => Number(n) <= 255 && String(Number(n)) === n) ? ip : null
  }
  if (!ip.includes(":") || !/^[a-f\d:.]+$/i.test(ip)) return null
  try {
    const host = new URL("http://[" + ip + "]").hostname.slice(1, -1)
    const [prefix, suffix] = host.split("::")
    const left = prefix ? prefix.split(":") : []
    const right = suffix ? suffix.split(":") : []
    return [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right]
      .map(group => group.padStart(4, "0")).join(":")
  } catch {
    return null
  }
}

export function clientIp(request: Request, env: Env) {
  const ip = request.headers.get("CF-Connecting-IP")
  if (ip === null) return localBypass(request, env) ? "127.0.0.1" : null
  return expand(ip)
}

export function maskSubnet(ip: string) {
  const full = expand(ip)
  if (!full) throw new Error("Invalid IP")
  return full.includes(":") ? full.split(":").slice(0, 4).join(":") + ":0000:0000:0000:0000/64"
    : full.split(".").slice(0, 3).join(".") + ".0/24"
}

export function preGate(binding: "RL_AUTH_IP" | "RL_READ_IP"): MiddlewareHandler<WorkerEnv> {
  return async (c, next) => {
    const ip = clientIp(c.req.raw, c.env)
    if (!ip) return fail(c, "IP_UNAVAILABLE", 403)
    const limiter = c.env[binding]
    if (limiter && !(await limiter.limit({ key: ip })).success) {
      c.set("ip", ip)
      await recordSecurityEvent(c, "RATE_LIMITED", "warn", binding)
      return fail(c, "RATE_LIMITED", 429, { "Retry-After": "60" })
    }
    c.set("ip", ip)
    return next()
  }
}

type Window = [key: string, seconds: number, limit: number]

export async function rateLimit(env: Env, windows: Window[]) {
  const now = Date.now()
  const rules = await Promise.all(windows.map(async ([key, seconds, limit]) => ({
    hash: await hmacSha256Hex(env.HMAC_PEPPER, "limit:" + seconds + ":" + key),
    duration: seconds * 1000, limit,
  })))
  const { results } = await env.DB.prepare(`
    WITH rules AS MATERIALIZED (
      SELECT value->>'hash' AS hash, value->>'duration' AS duration, value->>'limit' AS max_hits
      FROM json_each(?)
    ), active AS MATERIALIZED (
      SELECT rules.*, r.hits, r.window_start, r.expires_at FROM rules
      LEFT JOIN rate_limits r ON r.key_hash = rules.hash AND r.expires_at > ?
    )
    INSERT INTO rate_limits (key_hash, window_start, hits, expires_at)
    SELECT hash, coalesce(window_start, ?), 1, coalesce(expires_at, ? + duration)
    FROM active WHERE NOT EXISTS (SELECT 1 FROM active WHERE hits >= max_hits)
    ON CONFLICT(key_hash, window_start) DO UPDATE SET hits = hits + 1
    WHERE hits < (SELECT max_hits FROM rules WHERE hash = excluded.key_hash)
    RETURNING hits
  `).bind(JSON.stringify(rules), now, now, now).all()
  if (results.length === rules.length) return 0
  const until = await env.DB.prepare(`
    SELECT max(expires_at) FROM rate_limits JOIN json_each(?) ON key_hash = value->>'hash'
    WHERE expires_at > ? AND hits >= value->>'limit'
  `).bind(JSON.stringify(rules), now).first<number>("max(expires_at)")
  return Math.max(1, Math.ceil(((until ?? now) - now) / 1000))
}

export function kstDay(now = Date.now()) {
  return new Date(now + 9 * 3600000).toISOString().slice(0, 10)
}

export async function reserveEmail(env: Env, day: string) {
  const cap = Number(env.DAILY_EMAIL_CAP)
  if (!Number.isSafeInteger(cap) || cap <= 0) return false
  return !!await env.DB.prepare(`
    INSERT INTO daily_quotas(day, count) VALUES (?, 1)
    ON CONFLICT(day) DO UPDATE SET count = count + 1 WHERE count < ? RETURNING count
  `).bind(day, cap).first()
}

export function rollbackEmail(env: Env, day: string) {
  return env.DB.prepare("UPDATE daily_quotas SET count = count - 1 WHERE day = ? AND count > 0").bind(day)
}
