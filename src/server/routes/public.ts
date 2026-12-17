import { Hono, type Context } from "hono"
import * as v from "valibot"
import { preset, siteConfig } from "../../generated/preset"
import {
  resolveAllowedEmailDomains, validateAndCanonicalizeEmail, validateAndCanonicalizeStudentId,
  validateDepartment, validatePersonName,
} from "../../shared/identity"
import { OtpRequestSchema, SignSchema, WithdrawConfirmSchema, WithdrawRequestSchema, type WithdrawConfirm } from "../../shared/schema"
import { fail, type WorkerEnv } from "../middleware/geoblock"
import { encryptPiiField, generateOtp6, hmacSha256Hex, safeEqual } from "../lib/crypto"
import { sendOtpEmail } from "../lib/email"
import { recordSecurityEvent } from "../lib/monitor"
import { kstDay, maskSubnet, preGate, rateLimit, reserveEmail, rollbackEmail } from "../lib/rate-limit"
import { verifyTurnstile } from "../lib/turnstile"
import type { Env } from "../env"

type Ctx = Context<WorkerEnv>
export type Purpose = "sign" | "withdraw" | "purge"
type Stats = { total: number; enrolled: number; alumni: number; updatedAt: number }
const cache = new WeakMap<D1Database, { stats?: Stats }>()
const auth = preGate("RL_AUTH_IP")
export const publicRoutes = new Hono<WorkerEnv>()

export async function getStats(db: D1Database) {
  const now = Date.now()
  const entry = cache.get(db) ?? {}
  if (entry.stats && now - entry.stats.updatedAt < 5000) return entry.stats
  cache.set(db, entry)
  const { results } = await db.prepare("SELECT key, value FROM stats_counters").bind().all<{ key: string; value: number }>()
  const stats = { total: 0, enrolled: 0, alumni: 0, updatedAt: now }
  for (const { key, value } of results) {
    if (key === "total" || key === "enrolled" || key === "alumni") stats[key] = value
  }
  if (!entry.stats || now >= entry.stats.updatedAt) entry.stats = stats
  return stats
}

export const invalidateStats = (db: D1Database) => { cache.delete(db) }

publicRoutes.get("/api/health", async c => {
  await c.env.DB.prepare("SELECT 1").bind().first()
  return c.json({ ok: true, db: "ok", presetId: preset.presetId })
})
publicRoutes.get("/api/stats", preGate("RL_READ_IP"), async c => c.json(await getStats(c.env.DB)))
publicRoutes.get("/api/config", preGate("RL_READ_IP"), c => c.json({ ok: true, turnstileSiteKey: c.env.TURNSTILE_SITE_KEY }))

export async function identity(env: Env, input: string) {
  const allowed = resolveAllowedEmailDomains(preset,
    [...siteConfig.extraEmailDomains, ...env.EXTRA_EMAIL_DOMAINS?.split(",") ?? []],
    [...siteConfig.disabledEmailDomains, ...env.DISABLED_EMAIL_DOMAINS?.split(",") ?? []])
  const { email, domain, canonical } = validateAndCanonicalizeEmail(input, preset, allowed)
  return { email, domain, hash: await hmacSha256Hex(env.HMAC_PEPPER, "email:" + canonical) }
}

export function maskEmail(address: string) {
  const at = address.indexOf("@")
  if (at <= 0) return "***"
  const local = address.slice(0, at)
  return local.slice(0, Math.min(2, local.length)) + "***" + address.slice(at)
}

const challengeResponse = (c: Ctx, challengeId: string) =>
  c.json({ ok: true, challengeId, expiresInSec: 300, resendCooldownSec: 60 })

export const otpHash = (env: Env, id: string, purpose: Purpose, hash: string, otp: string) =>
  hmacSha256Hex(env.OTP_PEPPER, [id, purpose, hash, otp].join(":"))

async function pace(startedAt: number) {
  const floor = 450 + (crypto.getRandomValues(new Uint8Array(1))[0]! % 151)
  const remain = Math.ceil(floor - (performance.now() - startedAt))
  if (remain > 0) await new Promise(resolve => setTimeout(resolve, remain))
}

async function requestOtp(c: Ctx, purpose: "sign" | "withdraw") {
  const { env } = c
  const input = v.safeParse(purpose === "sign" ? OtpRequestSchema : WithdrawRequestSchema, c.var.parsedBody)
  if (!input.success) return fail(c, "INVALID_REQUEST", 400)
  if (purpose === "sign" && env.SIGNATURES_CLOSED === "1") return fail(c, "SIGNATURES_CLOSED", 403)
  const { email, hash } = await identity(env, input.output.email)
  const ip = c.var.ip
  const check = await verifyTurnstile(env, input.output.turnstileToken, purpose === "sign" ? "otp_request" : "withdraw_otp", ip)
  if (!check.ok) {
    await recordSecurityEvent(c, "TURNSTILE_FAILED", "warn", check.upstreamError ? "upstream" : purpose)
    return check.upstreamError ? fail(c, "TURNSTILE_UNAVAILABLE", 503) : fail(c, "TURNSTILE_INVALID", 400)
  }

  const retry = await rateLimit(env, [["ip:" + ip, 3600, 10], ["subnet:" + maskSubnet(ip), 3600, 30]])
  if (retry) {
    await recordSecurityEvent(c, "RATE_LIMITED", "warn", "otp-ip")
    return fail(c, "RATE_LIMITED", 429, { "Retry-After": String(retry) })
  }

  const startedAt = performance.now()
  const key = "email:" + hash
  const limited = await rateLimit(env, [[key, 60, 1], [key, 900, 3], [key, 86400, 5]])
  const id = crypto.randomUUID()
  if (limited || (purpose === "withdraw" && !await env.DB.prepare("SELECT 1 FROM signatures WHERE email_hmac = ?").bind(hash).first())) {
    await pace(startedAt)
    return challengeResponse(c, id)
  }

  const otp = generateOtp6()
  const digest = await otpHash(env, id, purpose, hash, otp)
  const now = Date.now()
  const day = kstDay(now)
  if (!await reserveEmail(env, day)) {
    await recordSecurityEvent(c, "MAIL_FAILED", "warn", "daily-quota")
    return fail(c, "DAILY_QUOTA_EXCEEDED", 503)
  }
  try {
    await env.DB.prepare(`
      INSERT INTO otp_challenges (id, purpose, email_hmac, otp_hmac, status, expires_at, created_at)
      VALUES (?, ?, ?, ?, 'PENDING', ?, ?)
    `).bind(id, purpose, hash, digest, now + 300000, now).run()
    await sendOtpEmail(env, email, otp, id, purpose, preset.shortKo)
  } catch {
    await env.DB.batch([
      env.DB.prepare("UPDATE otp_challenges SET status = 'SEND_FAILED' WHERE id = ? AND status = 'PENDING'").bind(id),
      rollbackEmail(env, day),
    ])
    await recordSecurityEvent(c, "MAIL_FAILED", "warn", env.EMAIL_PROVIDER)
    return fail(c, "MAIL_UNAVAILABLE", 503)
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE otp_challenges SET status = 'LOCKED' WHERE email_hmac = ? AND purpose = ? AND status = 'ACTIVE' AND id <> ?").bind(hash, purpose, id),
    env.DB.prepare("UPDATE otp_challenges SET status = 'ACTIVE' WHERE id = ? AND status = 'PENDING'").bind(id),
  ])
  if (purpose === "withdraw") await pace(startedAt)
  return challengeResponse(c, id)
}

publicRoutes.post("/api/otp/request", auth, c => requestOtp(c, "sign"))
publicRoutes.post("/api/withdraw/request", auth, c => requestOtp(c, "withdraw"))

export async function consumeOtp(c: Ctx, purpose: Purpose, hash: string, proof: WithdrawConfirm) {
  const { DB } = c.env
  const id = proof.challengeId
  const now = Date.now()
  const attempt = await DB.prepare(`
    UPDATE otp_challenges SET attempts = attempts + 1
    WHERE id = ? AND purpose = ? AND email_hmac = ? AND status = 'ACTIVE' AND expires_at > ? AND attempts < 5
    RETURNING attempts, otp_hmac
  `).bind(id, purpose, hash, now).first<{ attempts: number; otp_hmac: string }>()
  if (!attempt) {
    const row = await DB.prepare(`
      SELECT status, attempts FROM otp_challenges WHERE id = ? AND purpose = ? AND email_hmac = ? AND expires_at > ?
    `).bind(id, purpose, hash, now).first<{ status: string; attempts: number }>()
    if (row?.status === "CONSUMED") return fail(c, "OTP_ALREADY_USED", 409)
    if ((row?.attempts ?? 0) >= 5) return fail(c, "OTP_LOCKED", 429)
    return c.json({ ok: false, error: "OTP_INVALID", remainingAttempts: 0 }, 400)
  }
  if (!await safeEqual(attempt.otp_hmac, await otpHash(c.env, id, purpose, hash, proof.otp))) {
    if (attempt.attempts >= 5) {
      await DB.prepare("UPDATE otp_challenges SET status = 'LOCKED' WHERE id = ? AND status = 'ACTIVE'").bind(id).run()
      await recordSecurityEvent(c, "OTP_LOCKED", "warn", purpose)
      return fail(c, "OTP_LOCKED", 429)
    }
    return c.json({ ok: false, error: "OTP_INVALID", remainingAttempts: 5 - attempt.attempts }, 400)
  }
  const usedAt = Date.now()
  const used = await DB.prepare(`
    UPDATE otp_challenges SET status = 'CONSUMED', used_at = ?
    WHERE id = ? AND purpose = ? AND email_hmac = ? AND status = 'ACTIVE' AND expires_at > ? RETURNING id
  `).bind(usedAt, id, purpose, hash, usedAt).first()
  if (!used) return fail(c, "OTP_ALREADY_USED", 409)
}

publicRoutes.post("/api/sign", auth, async c => {
  const { env } = c
  if (env.SIGNATURES_CLOSED === "1") return fail(c, "SIGNATURES_CLOSED", 403)
  const input = v.safeParse(SignSchema, c.var.parsedBody)
  if (!input.success) return fail(c, "INVALID_REQUEST", 400)
  const data = input.output
  const { hash, domain } = await identity(env, data.email)
  const studentId = validateAndCanonicalizeStudentId(data.studentId, preset)
  const name = validatePersonName(data.name)
  const department = validateDepartment(data.department)
  const error = await consumeOtp(c, "sign", hash, data)
  if (error) return error

  const encrypt = (field: string, value: string) => encryptPiiField(env.PII_ENC_KEY, value, hash + ":" + data.status + ":" + field)
  const [studentHash, nameEnc, studentEnc, departmentEnc] = await Promise.all([
    hmacSha256Hex(env.HMAC_PEPPER, "student:" + studentId),
    encrypt("name", name), encrypt("student_id", studentId), encrypt("department", department),
  ])
  const signedAt = Date.now()
  const inserted = await env.DB.prepare(`
    INSERT INTO signatures (email_hmac, email_domain, student_id_hmac, status, name_enc, student_id_enc,
      department_enc, consent_version, consent_collect_at, consent_third_party_at, signed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT DO NOTHING RETURNING email_hmac
  `).bind(hash, domain, studentHash, data.status, nameEnc, studentEnc, departmentEnc,
    data.consentVersion, signedAt, signedAt, signedAt).first()
  if (!inserted) return fail(c, "ALREADY_SIGNED", 409)
  invalidateStats(env.DB)
  return c.json({ ok: true, signedAt, stats: await getStats(env.DB) }, 201)
})

publicRoutes.post("/api/withdraw/confirm", auth, async c => {
  const input = v.safeParse(WithdrawConfirmSchema, c.var.parsedBody)
  if (!input.success) return fail(c, "INVALID_REQUEST", 400)
  const { hash } = await identity(c.env, input.output.email)
  const error = await consumeOtp(c, "withdraw", hash, input.output)
  if (error) return error
  const { DB } = c.env
  const deleted = await DB.prepare("DELETE FROM signatures WHERE email_hmac = ? RETURNING email_hmac").bind(hash).first()
  if (!deleted) return fail(c, "SIGNATURE_NOT_FOUND", 404)
  invalidateStats(DB)
  return c.json({ ok: true, withdrawn: true, stats: await getStats(DB) })
})
