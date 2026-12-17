import type { Context } from "hono"
import { preset } from "../../generated/preset"
import type { WorkerEnv } from "../middleware/geoblock"
import { hmacSha256Hex } from "./crypto"

export type Severity = "info" | "warn" | "critical"
export type SecurityEventType =
  | "GEO_BLOCKED" | "ORIGIN_BLOCKED" | "RATE_LIMITED" | "TURNSTILE_FAILED"
  | "OTP_LOCKED" | "ADMIN_LOGIN_FAILED" | "ADMIN_SESSION_REJECTED"
  | "PURGE_REQUESTED" | "PURGE_FAILED" | "PURGE_EXECUTED" | "EXPORT_EXECUTED" | "MAIL_FAILED"

export function safeWebhookUrl(raw?: string) {
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== "https:") return null
    const host = url.hostname.toLowerCase()
    if (!host || host === "localhost" || /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|\[?::1\]?|\[?fe80:|\[?fc|\[?fd)/.test(host)) {
      return null
    }
    return url.href
  } catch {
    return null
  }
}

export async function recordSecurityEvent(
  c: Context<WorkerEnv>,
  type: SecurityEventType,
  severity: Severity,
  detail?: string,
  persist = true,
) {
  const now = Date.now()
  const path = c.req.path.slice(0, 120)
  const note = detail?.slice(0, 160) ?? null
  const ip = c.get("ip")
  const ipHmac = ip ? await hmacSha256Hex(c.env.HMAC_PEPPER, "ip:" + ip).catch(() => null) : null
  if (c.env.ENVIRONMENT !== "test") {
    console.warn(JSON.stringify({
      kind: "security_event", presetId: preset.presetId, type, severity, path, detail: note, ipHash8: ipHmac?.slice(0, 8) ?? null, at: now,
    }))
  }
  if (persist) {
    await c.env.DB.prepare(`
      INSERT INTO security_events (id, event_type, severity, ip_hmac, path, detail, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(crypto.randomUUID(), type, severity, ipHmac, path, note, now).run().catch(() => {})
  }
  const webhook = severity === "critical" ? safeWebhookUrl(c.env.ALERT_WEBHOOK_URL) : null
  if (webhook) {
    const summary = `[${preset.shortKo} 보안관제/${severity.toUpperCase()}] ${type} (${path}${note ? " · " + note : ""})`
    const send = fetch(webhook, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(3000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: summary, content: summary, presetId: preset.presetId, type, severity, path, detail: note, timestamp: new Date(now).toISOString(),
      }),
    }).catch(() => {})
    try { c.executionCtx.waitUntil(send) } catch { await send }
  }
}
