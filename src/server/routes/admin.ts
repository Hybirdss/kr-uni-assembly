import { Hono, type Context } from "hono"
import * as v from "valibot"
import { preset } from "../../generated/preset"
import { AdminExportSchema, AdminLoginSchema, AdminPurgeSchema } from "../../shared/schema"
import { decryptPiiField, encryptPiiField, generateOtp6, generateTokenB64u, hmacSha256Hex, verifyAdminPassword } from "../lib/crypto"
import { csvHeader, sanitizeCsvCell } from "../lib/csv"
import { sendOtpEmail } from "../lib/email"
import { recordSecurityEvent, safeWebhookUrl } from "../lib/monitor"
import { kstDay, preGate, rateLimit, reserveEmail, rollbackEmail } from "../lib/rate-limit"
import { verifyTurnstile } from "../lib/turnstile"
import { adminAuth, sessionCookie } from "../middleware/admin-auth"
import { fail, type WorkerEnv } from "../middleware/geoblock"
import { consumeOtp, getStats, identity, invalidateStats, maskEmail, otpHash } from "./public"

const auth = preGate("RL_AUTH_IP")
export const adminRoutes = new Hono<WorkerEnv>()

type AuditAction = "LOGIN" | "LOGOUT" | "EXPORT_CSV" | "PURGE_REQUEST" | "PURGE_ALL"
type AuditRow = { id: string; action: AuditAction; reason: string | null; row_count: number | null; created_at: number }
type SecurityRow = { event_type: string; severity: string; path: string; detail: string | null; created_at: number }
type SecurityCountRow = { event_type: string; severity: string; count: number }
type Signature = {
  email_hmac: string; status: string; name_enc: string; student_id_enc: string; department_enc: string
  email_domain: string; signed_at: number
}

const ipHash = (c: Context<WorkerEnv>) => hmacSha256Hex(c.env.HMAC_PEPPER, "ip:" + c.var.ip)

async function adminIdentity(c: Context<WorkerEnv>) {
  if (!c.env.ADMIN_EMAIL) return null
  try { return await identity(c.env, c.env.ADMIN_EMAIL) } catch { return null }
}

async function audit(c: Context<WorkerEnv>, action: AuditAction, reason?: string, rows: number | null = null) {
  const id = crypto.randomUUID()
  const encrypted = reason ? await encryptPiiField(c.env.PII_ENC_KEY, reason, "audit:" + id) : null
  return c.env.DB.prepare(`
    INSERT INTO admin_audit_logs (id, action, reason, row_count, ip_hmac, created_at)
    VALUES (?, ?, ?, CASE WHEN ? = 'PURGE_ALL' THEN (SELECT count(*) FROM signatures) ELSE ? END, ?, ?)
    RETURNING row_count
  `).bind(id, action, encrypted, action, rows, await ipHash(c), Date.now())
}

adminRoutes.post("/api/admin/login", auth, async c => {
  const input = v.safeParse(AdminLoginSchema, c.var.parsedBody)
  if (!input.success) return fail(c, "INVALID_REQUEST", 400)
  const { env } = c
  const { password, turnstileToken } = input.output
  const check = await verifyTurnstile(env, turnstileToken, "admin_login", c.var.ip)
  if (!check.ok) {
    await recordSecurityEvent(c, "TURNSTILE_FAILED", "warn", "admin_login")
    return check.upstreamError ? fail(c, "TURNSTILE_UNAVAILABLE", 503) : fail(c, "TURNSTILE_INVALID", 400)
  }
  const retry = await rateLimit(env, [["login:" + c.var.ip, 900, 5]])
  if (retry) {
    await recordSecurityEvent(c, "RATE_LIMITED", "warn", "admin-login")
    return fail(c, "RATE_LIMITED", 429, { "Retry-After": String(retry) })
  }
  if (!await verifyAdminPassword(password, env.ADMIN_PASSWORD_HASH)) {
    await recordSecurityEvent(c, "ADMIN_LOGIN_FAILED", "critical", "invalid-password")
    return fail(c, "INVALID_CREDENTIALS", 401)
  }

  const sid = generateTokenB64u()
  const idHash = await hmacSha256Hex(env.SESSION_PEPPER, sid)
  const csrfToken = await hmacSha256Hex(env.SESSION_PEPPER, "csrf:" + idHash)
  const now = Date.now()
  const expiresAt = now + 1800000
  await env.DB.batch([
    env.DB.prepare("UPDATE admin_sessions SET revoked_at = ? WHERE revoked_at IS NULL").bind(now),
    env.DB.prepare("INSERT INTO admin_sessions (id_hash, ip_hmac, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .bind(idHash, await ipHash(c), now, expiresAt),
    await audit(c, "LOGIN"),
  ])
  sessionCookie(c, sid)
  return c.json({ ok: true, csrfToken, expiresAt })
})

adminRoutes.get("/api/admin/session", preGate("RL_READ_IP"), adminAuth, async c => {
  const { DB } = c.env
  const since = Date.now() - 86400000
  const [stats, used, logs, counts, events, admin] = await Promise.all([
    getStats(DB),
    DB.prepare("SELECT count FROM daily_quotas WHERE day = ?").bind(kstDay()).first<number>("count"),
    DB.prepare("SELECT id, action, reason, row_count, created_at FROM admin_audit_logs ORDER BY created_at DESC LIMIT ?")
      .bind(20).all<AuditRow>(),
    DB.prepare("SELECT event_type, severity, count(*) AS count FROM security_events WHERE created_at >= ? GROUP BY event_type, severity")
      .bind(since).all<SecurityCountRow>(),
    DB.prepare("SELECT event_type, severity, path, detail, created_at FROM security_events ORDER BY created_at DESC LIMIT ?")
      .bind(25).all<SecurityRow>(),
    adminIdentity(c),
  ])
  const recentAuditLogs = await Promise.all(logs.results.map(async row => ({
    action: row.action, rowCount: row.row_count, createdAt: row.created_at,
    reason: row.reason ? await decryptPiiField(c.env.PII_ENC_KEY, row.reason, "audit:" + row.id) : null,
  })))
  const byType: Record<string, number> = {}
  let total24h = 0
  let critical24h = 0
  for (const row of counts.results) {
    byType[row.event_type] = (byType[row.event_type] ?? 0) + row.count
    total24h += row.count
    if (row.severity === "critical") critical24h += row.count
  }
  return c.json({
    ok: true, csrfToken: c.var.csrfToken, stats, dailyEmailUsed: used ?? 0,
    dailyEmailCap: Number(c.env.DAILY_EMAIL_CAP),
    adminEmailMasked: admin ? maskEmail(admin.email) : null,
    webhookConfigured: Boolean(safeWebhookUrl(c.env.ALERT_WEBHOOK_URL)),
    securitySummary: { total24h, critical24h, byType },
    recentSecurityEvents: events.results.map(row => ({
      eventType: row.event_type, severity: row.severity, path: row.path, detail: row.detail, createdAt: row.created_at,
    })),
    recentAuditLogs,
  })
})

adminRoutes.post("/api/admin/logout", auth, adminAuth, async c => {
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE admin_sessions SET revoked_at = ? WHERE id_hash = ?").bind(Date.now(), c.var.idHash),
    await audit(c, "LOGOUT"),
  ])
  sessionCookie(c)
  return c.json({ ok: true })
})

adminRoutes.post("/api/admin/export", auth, adminAuth, async c => {
  const input = v.safeParse(AdminExportSchema, c.var.parsedBody)
  if (!input.success) return fail(c, "INVALID_REQUEST", 400)
  const { DB, PII_ENC_KEY } = c.env
  const { results } = await DB.prepare(`
    SELECT email_hmac, status, name_enc, student_id_enc, department_enc, email_domain, signed_at
    FROM signatures ORDER BY signed_at, rowid
  `).bind().all<Signature>()
  const lines = [csvHeader]
  for (const row of results) {
    const decrypt = (field: string, value: string) =>
      decryptPiiField(PII_ENC_KEY, value, row.email_hmac + ":" + row.status + ":" + field)
    const fields = await Promise.all([
      decrypt("name", row.name_enc), decrypt("student_id", row.student_id_enc), decrypt("department", row.department_enc),
    ])
    lines.push([row.status, ...fields, row.email_domain, new Date(row.signed_at).toISOString()]
      .map(sanitizeCsvCell).join(",") + "\r\n")
  }
  await (await audit(c, "EXPORT_CSV", input.output.reason, results.length)).run()
  await recordSecurityEvent(c, "EXPORT_EXECUTED", "critical", "rows:" + results.length)
  return new Response(lines.join(""), { headers: {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": 'attachment; filename="signatures.csv"',
  } })
})

adminRoutes.post("/api/admin/purge/request", auth, adminAuth, async c => {
  const { env } = c
  const admin = await adminIdentity(c)
  if (!admin) return fail(c, "ADMIN_EMAIL_UNCONFIGURED", 503)
  const retry = await rateLimit(env, [["purge_ip:" + c.var.ip, 900, 3], ["purge_email:" + admin.hash, 60, 1]])
  if (retry) {
    await recordSecurityEvent(c, "RATE_LIMITED", "warn", "purge-request")
    return fail(c, "RATE_LIMITED", 429, { "Retry-After": String(retry) })
  }
  const id = crypto.randomUUID()
  const otp = generateOtp6()
  const digest = await otpHash(env, id, "purge", admin.hash, otp)
  const now = Date.now()
  const day = kstDay(now)
  if (!await reserveEmail(env, day)) {
    await recordSecurityEvent(c, "MAIL_FAILED", "warn", "purge-daily-quota")
    return fail(c, "DAILY_QUOTA_EXCEEDED", 503)
  }
  try {
    await env.DB.prepare(`
      INSERT INTO otp_challenges (id, purpose, email_hmac, otp_hmac, status, expires_at, created_at)
      VALUES (?, 'purge', ?, ?, 'PENDING', ?, ?)
    `).bind(id, admin.hash, digest, now + 300000, now).run()
    await sendOtpEmail(env, admin.email, otp, id, "purge", preset.shortKo)
  } catch {
    await env.DB.batch([
      env.DB.prepare("UPDATE otp_challenges SET status = 'SEND_FAILED' WHERE id = ? AND status = 'PENDING'").bind(id),
      rollbackEmail(env, day),
    ])
    await recordSecurityEvent(c, "MAIL_FAILED", "warn", "purge-mail")
    return fail(c, "MAIL_UNAVAILABLE", 503)
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE otp_challenges SET status = 'LOCKED' WHERE email_hmac = ? AND purpose = 'purge' AND status = 'ACTIVE' AND id <> ?").bind(admin.hash, id),
    env.DB.prepare("UPDATE otp_challenges SET status = 'ACTIVE' WHERE id = ? AND status = 'PENDING'").bind(id),
    await audit(c, "PURGE_REQUEST"),
  ])
  await recordSecurityEvent(c, "PURGE_REQUESTED", "critical", "school-email-otp")
  return c.json({ ok: true, challengeId: id, maskedEmail: maskEmail(admin.email), expiresInSec: 300 })
})

adminRoutes.post("/api/admin/purge", auth, adminAuth, async c => {
  const input = v.safeParse(AdminPurgeSchema, c.var.parsedBody)
  if (!input.success) return fail(c, "INVALID_REQUEST", 400)
  const admin = await adminIdentity(c)
  if (!admin) return fail(c, "ADMIN_EMAIL_UNCONFIGURED", 503)
  if (!await verifyAdminPassword(input.output.password, c.env.ADMIN_PASSWORD_HASH)) {
    await recordSecurityEvent(c, "PURGE_FAILED", "critical", "invalid-password")
    return fail(c, "INVALID_CREDENTIALS", 403)
  }
  const otpError = await consumeOtp(c, "purge", admin.hash, {
    email: admin.email, challengeId: input.output.challengeId, otp: input.output.otp,
  })
  if (otpError) {
    await recordSecurityEvent(c, "PURGE_FAILED", "critical", "invalid-email-otp")
    return otpError
  }
  const { DB } = c.env
  const [count] = await DB.batch<{ row_count: number }>([
    await audit(c, "PURGE_ALL", input.output.reason),
    DB.prepare("DELETE FROM signatures").bind(),
    DB.prepare("DELETE FROM otp_challenges").bind(),
    DB.prepare("DELETE FROM rate_limits").bind(),
    DB.prepare("DELETE FROM daily_quotas").bind(),
    DB.prepare("DELETE FROM admin_sessions").bind(),
    DB.prepare("UPDATE stats_counters SET value = ?").bind(0),
  ])
  invalidateStats(DB)
  sessionCookie(c)
  const purgedSignatures = count!.results[0]!.row_count
  await recordSecurityEvent(c, "PURGE_EXECUTED", "critical", "rows:" + purgedSignatures)
  return c.json({ ok: true, purgedSignatures, nextCliStep: "npm run handover:purge-infra" })
})
