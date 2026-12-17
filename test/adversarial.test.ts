import { env } from "cloudflare:workers"
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vitest"
import catalog from "../data/universities.kr.json"
import { validateAndCanonicalizeEmail } from "../src/shared/identity"
import { parse } from "valibot"
import { preset } from "../src/generated/preset"
import { app } from "../src/server"
import type { Env } from "../src/server/env"
import { decryptPiiField, encryptPiiField, hashAdminPassword } from "../src/server/lib/crypto"
import { sanitizeCsvCell } from "../src/server/lib/csv"
import { sendOtpEmail } from "../src/server/lib/email"
import { CONSENT_VERSION, UniversityPresetSchema } from "../src/shared/schema"
import { resetDb } from "./setup"

const email = "student@" + preset.emailDomains[0]
const otpPath = "/api/otp/request"
const otpBody = { email, turnstileToken: "test-otp_request" }
const profile = {
  name: "김민지", department: "컴퓨터공학과", studentId: "20241234", status: "enrolled",
  consentCollect: true, consentThirdParty: true, consentVersion: CONSENT_VERSION,
}
const empty = { total: 0, enrolled: 0, alumni: 0 }
const endpoints = {
  resend: "https://api.resend.com/emails",
  brevo: "https://api.brevo.com/v3/smtp/email",
  ses: "https://email.ap-northeast-2.amazonaws.com/v2/email/outbound-emails",
}
let bindings: Env
let verification: Record<string, unknown>
let verifyStatus: number
let mailStatus: number
const mail: Request[] = []
const webhooks: Request[] = []
const unexpected: string[] = []
const webhookEndpoint = "https://hooks.example.test/security"

beforeEach(async () => {
  await resetDb(env.DB)
  bindings = {
    ...env,
    ADMIN_EMAIL: "admin@" + preset.emailDomains[0],
    ASSETS: { fetch: async () => new Response("asset"), connect: () => { throw new Error("No sockets") } },
    BREVO_API_KEY: "test-brevo", AWS_ACCESS_KEY_ID: "TESTKEY", AWS_SECRET_ACCESS_KEY: "test-secret",
  }
  verification = {}
  verifyStatus = mailStatus = 200
  mail.length = webhooks.length = unexpected.length = 0
  const original = globalThis.fetch.bind(globalThis)
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (["localhost", "127.0.0.1"].includes(url.hostname)) return original(input, init)
    const req = new Request(input, init)
    if (url.origin === env.APP_ORIGIN) return app.fetch(req, bindings)
    if (url.href === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      const token = new URLSearchParams(await req.text()).get("response")
      return Response.json({
        success: true, hostname: "assembly.test", action: token?.slice(5),
        challenge_ts: new Date(Date.now()).toISOString(), ...verification,
      }, { status: verifyStatus })
    }
    if (Object.values(endpoints).includes(url.href)) {
      mail.push(req)
      return Response.json({}, { status: mailStatus })
    }
    if (url.href === webhookEndpoint) {
      webhooks.push(req)
      return Response.json({ ok: true })
    }
    unexpected.push(url.href)
    throw new Error("Unexpected outbound request")
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  expect(unexpected).toEqual([])
})

async function request(path: string, body?: unknown, headers: Record<string, string> = {}, cf: { country?: string } = { country: "KR" }) {
  const req = new Request(env.APP_ORIGIN + path, {
    cf, headers: { "CF-Connecting-IP": "192.0.2.1", Origin: env.APP_ORIGIN, "Content-Type": "application/json", ...headers },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  })
  const res = await app.fetch(req, bindings)
  expect(res.headers.has("Access-Control-Allow-Origin")).toBe(false)
  return res
}

async function denied(result: Promise<Response>, status: number, error: string) {
  const res = await result
  expect(res.status, error).toBe(status)
  expect(await res.json()).toMatchObject({ ok: false, error })
  return res.headers
}

describe("T01 country gate", () => {
  for (const path of ["/", "/api/stats", otpPath, "/admin"]) {
    it(path, async () => {
      const body = path === otpPath ? otpBody : undefined
      for (const country of ["US", "CN", "JP", "XX", "T1", undefined]) {
        const headers = await denied(request(path, body, {}, country ? { country } : {}), 403, "GEO_BLOCKED")
        expect(headers.get("X-Geo-Block")).toBe("fail-closed")
      }
      await denied(request(path, body, { "CF-IPCountry": "KR" }, { country: "US" }), 403, "GEO_BLOCKED")
      expect((await request(path, body)).status).toBe(200)
    })
  }
})

it("T02 enforces same-origin JSON, byte limit, methods, prototype safety and strict keys", async () => {
  await denied(request(otpPath, otpBody, { Origin: "https://other.test" }), 403, "FORBIDDEN_ORIGIN")
  await denied(request(otpPath, otpBody, { "Sec-Fetch-Site": "cross-site" }), 403, "FORBIDDEN_ORIGIN")
  await denied(request(otpPath, otpBody, { "Sec-Fetch-Mode": "navigate" }), 403, "FORBIDDEN_ORIGIN")
  await denied(request(otpPath, otpBody, { "Content-Type": "text/plain" }), 415, "UNSUPPORTED_MEDIA_TYPE")
  for (const method of ["PUT", "DELETE", "OPTIONS"]) {
    const req = new Request(env.APP_ORIGIN + otpPath, {
      cf: { country: "KR" }, method, headers: { "CF-Connecting-IP": "192.0.2.1", Origin: env.APP_ORIGIN },
    })
    const headers = await denied(app.fetch(req, bindings), 405, "METHOD_NOT_ALLOWED")
    expect(headers.get("Allow")).toBe("GET, HEAD, POST")
  }
  for (const raw of ["[]", '"x"', '{"__proto__":{"polluted":true}}', '{"constructor":{}}']) {
    const req = new Request(env.APP_ORIGIN + otpPath, {
      cf: { country: "KR" }, method: "POST", body: raw,
      headers: { "CF-Connecting-IP": "192.0.2.1", Origin: env.APP_ORIGIN, "Content-Type": "application/json" },
    })
    await denied(app.fetch(req, bindings), 400, "INVALID_JSON")
  }
  const padded = { ...otpBody, extra: "가".repeat(1300) }
  padded.extra += " ".repeat(4096 - new TextEncoder().encode(JSON.stringify(padded)).length)
  await denied(request(otpPath, padded), 400, "INVALID_REQUEST")
  await denied(request(otpPath, { ...padded, extra: padded.extra + " " }), 413, "PAYLOAD_TOO_LARGE")
  await denied(request(otpPath, { ...otpBody, extra: true }), 400, "INVALID_REQUEST")
  expect(mail).toHaveLength(0)
})

describe("T03 Turnstile", () => {
  it("requires a token", async () => {
    await denied(request(otpPath, { email }), 400, "INVALID_REQUEST")
    expect(mail).toHaveLength(0)
  })
  it.each([
    { success: false }, { hostname: "other.test" }, { action: "withdraw_otp" },
    { challenge_ts: new Date(0).toISOString() },
  ])("rejects %j", async override => {
    verification = override
    await denied(request(otpPath, otpBody), 400, "TURNSTILE_INVALID")
    expect(mail).toHaveLength(0)
  })
  it("fails closed on upstream error", async () => {
    verifyStatus = 500
    await denied(request(otpPath, otpBody), 503, "TURNSTILE_UNAVAILABLE")
    expect(mail).toHaveLength(0)
  })
})

async function challenge(address = email, withdraw = false) {
  const res = await request(withdraw ? "/api/withdraw/request" : otpPath, {
    email: address, turnstileToken: withdraw ? "test-withdraw_otp" : otpBody.turnstileToken,
  })
  expect(res.status).toBe(200)
  const data = await res.json<{ challengeId: string }>()
  expect(data).toEqual({ ok: true, challengeId: expect.stringMatching(/^[a-f0-9-]{36}$/), expiresInSec: 300, resendCooldownSec: 60 })
  return data.challengeId
}

async function proof(address = email, withdraw = false) {
  const count = mail.length
  const challengeId = await challenge(address, withdraw)
  expect(mail).toHaveLength(count + 1)
  const { text } = await mail[count]!.json<{ text: string }>()
  const otp = text.match(/인증번호 (\d{6})\b/)?.[1]
  expect(otp).toBeDefined()
  return { email: address, challengeId, otp: otp! }
}

function sign(data: Awaited<ReturnType<typeof proof>>, studentId = profile.studentId) {
  return request("/api/sign", { ...profile, ...data, studentId })
}

async function signed() {
  expect((await sign(await proof())).status).toBe(201)
}

async function countRows(table: string) {
  return env.DB.prepare("SELECT count(*) AS n FROM " + table).first<number>("n")
}

async function expectEmpty() {
  expect(await countRows("signatures")).toBe(0)
  const { results } = await env.DB.prepare("SELECT key, value FROM stats_counters").all<{ key: string; value: number }>()
  expect(Object.fromEntries(results.map(row => [row.key, row.value]))).toEqual(empty)
  expect(await (await request("/api/stats")).json()).toMatchObject(empty)
}

const minute = 60_000
function clock() {
  return vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 1))
}

describe("T04 enumeration and quotas", () => {
  it("masks cooldown and the sixth send within a day", async () => {
    const time = clock()
    const start = Date.now()
    await proof()
    time.mockReturnValue(start + 59_000)
    await challenge()
    expect(mail).toHaveLength(1)
    for (let i = 1; i <= 4; i++) {
      time.mockReturnValue(start + i * 16 * minute)
      await proof()
    }
    time.mockReturnValue(start + 80 * minute)
    await challenge()
    expect(mail).toHaveLength(5)
    time.mockReturnValue(start + 1440 * minute)
    await proof()
  })
  it("masks unknown withdrawal addresses with consistent pacing", async () => {
    const t0 = performance.now()
    await challenge(email, true)
    expect(performance.now() - t0).toBeGreaterThanOrEqual(420)
    expect(mail).toHaveLength(0)
  })
  it("limits the eleventh request from one IP", async () => {
    clock()
    for (let i = 0; i < 10; i++) await proof(i + email)
    const headers = await denied(request(otpPath, otpBody), 429, "RATE_LIMITED")
    expect(headers.get("Retry-After")).toBe("3600")
    expect(mail).toHaveLength(10)
  })
  it("stops at DAILY_EMAIL_CAP", async () => {
    clock()
    bindings.DAILY_EMAIL_CAP = "1"
    await proof("other" + email)
    await denied(request(otpPath, otpBody), 503, "DAILY_QUOTA_EXCEEDED")
    expect(mail).toHaveLength(1)
  })
})

describe("T05 OTP lifecycle", () => {
  it("expires after five minutes", async () => {
    const time = clock()
    const data = await proof()
    time.mockReturnValue(Date.now() + 5 * minute)
    await denied(sign(data), 400, "OTP_INVALID")
  })
  it("locks after five mistakes even for the correct sixth submission", async () => {
    const data = await proof()
    const wrong = { ...data, otp: data.otp === "000000" ? "000001" : "000000" }
    for (let i = 0; i < 4; i++) await denied(sign(wrong), 400, "OTP_INVALID")
    await denied(sign(wrong), 429, "OTP_LOCKED")
    await denied(sign(data), 429, "OTP_LOCKED")
    expect(await countRows("signatures")).toBe(0)
  })
  it("binds the challenge to the requested purpose", async () => {
    const data = await proof()
    await denied(request("/api/withdraw/confirm", data), 400, "OTP_INVALID")
    expect((await sign(data)).status).toBe(201)
  })
  it("invalidates prior active OTP when a newer OTP is issued", async () => {
    const time = clock()
    const first = await proof()
    time.mockReturnValue(Date.now() + 61_000)
    const second = await proof()
    await denied(sign(first), 400, "OTP_INVALID")
    expect((await sign(second)).status).toBe(201)
  })
})

it("T06 consumes a concurrent challenge once", async () => {
  const data = await proof()
  const responses = await Promise.all([sign(data), sign(data), sign(data)])
  expect(responses.map(r => r.status).sort()).toEqual([201, 409, 409])
  for (const res of responses.filter(r => r.status === 409)) {
    expect(await res.json()).toMatchObject({ error: "OTP_ALREADY_USED" })
  }
  expect(await countRows("signatures")).toBe(1)
  expect(await (await request("/api/stats")).json()).toMatchObject({ total: 1, enrolled: 1, alumni: 0 })
})

describe("T07 identity checks", () => {
  it("returns 422 for aliases, percent-hack, formula departments and strips zero-width chars", async () => {
    await denied(request(otpPath, { ...otpBody, email: email.replace("@", "+alias@") }), 422, "INVALID_EMAIL")
    await denied(request(otpPath, { ...otpBody, email: email.replace("@", "%relay@") }), 400, "INVALID_REQUEST")
    expect(() => validateAndCanonicalizeEmail(email.replace("@", "%relay@"), preset))
      .toThrow(expect.objectContaining({ status: 422, message: "INVALID_EMAIL" }))
    await denied(request(otpPath, { ...otpBody, email: "user@xn--bcher-kva.test" }), 400, "INVALID_REQUEST")
    expect(mail).toHaveLength(0)
    const data = await proof()
    for (const department of ["+컴퓨터공학과", "-법학과", "가"]) {
      await denied(request("/api/sign", { ...profile, ...data, department }), 422, "INVALID_DEPARTMENT")
    }
    const res = await request("/api/sign", { ...profile, ...data, name: "\u200B김민지\uFEFF", department: "컴퓨터\u200B공학과" })
    expect(res.status).toBe(201)
    const row = await env.DB.prepare("SELECT email_hmac, name_enc, department_enc FROM signatures").first<Record<string, string>>()
    assert.isNotNull(row)
    expect(await decryptPiiField(env.PII_ENC_KEY, row.name_enc!, row.email_hmac + ":enrolled:name")).toBe("김민지")
    expect(await decryptPiiField(env.PII_ENC_KEY, row.department_enc!, row.email_hmac + ":enrolled:department")).toBe("컴퓨터공학과")
  })
  it("unifies Google dots and shared domains and excludes staff", () => {
    const school = (id: string) => parse(UniversityPresetSchema, catalog.universities.find(p => p.presetId === id))
    const skku = school("skku")
    const canonical = (address: string) => validateAndCanonicalizeEmail(address, skku).canonical
    expect(canonical("a.b@g.skku.edu")).toBe(canonical("ab@g.skku.edu"))
    expect(canonical("ab@skku.edu")).toBe(canonical("ab@g.skku.edu"))
    expect(() => validateAndCanonicalizeEmail("test@kmu.ac.kr", school("kmu")))
      .toThrow(expect.objectContaining({ status: 422, message: "STAFF_DOMAIN_EXCLUDED" }))
  })
  it("returns 422 for dummy IDs and enforces unified duplicate 409 without student ID oracle", async () => {
    const time = clock()
    const data = await proof()
    for (const id of ["12345678", "00000000"]) await denied(sign(data, id), 422, "INVALID_STUDENT_ID")
    expect((await sign(data)).status).toBe(201)
    await denied(sign(await proof("second" + email)), 409, "ALREADY_SIGNED")
    time.mockReturnValue(Date.now() + 61_000)
    await denied(sign(await proof(email), "20249999"), 409, "ALREADY_SIGNED")
    expect(await countRows("signatures")).toBe(1)
  })
})

it("T08 withdraws once with consistent pacing, clears counters and allows re-signing", async () => {
  const time = clock()
  await signed()
  time.mockReturnValue(Date.now() + minute)
  const t0 = performance.now()
  const data = await proof(email, true)
  expect(performance.now() - t0).toBeGreaterThanOrEqual(420)
  const res = await request("/api/withdraw/confirm", data)
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ withdrawn: true, stats: empty })
  await denied(request("/api/withdraw/confirm", data), 409, "OTP_ALREADY_USED")
  await expectEmpty()
  time.mockReturnValue(Date.now() + minute)
  await signed()
})

it("T09 stores encrypted PII and authenticates the field name", async () => {
  await signed()
  const row = await env.DB.prepare("SELECT * FROM signatures").first<Record<string, string>>()
  assert.isNotNull(row)
  for (const value of [profile.name, profile.studentId, profile.department, email, "student@"]) {
    expect(JSON.stringify(Object.values(row))).not.toContain(value)
  }
  const aad = row.email_hmac + ":enrolled:"
  const decrypt = (field: string, ciphertext: string) => decryptPiiField(env.PII_ENC_KEY, ciphertext, aad + field)
  expect(await decrypt("name", row.name_enc!)).toBe(profile.name)
  expect(await decrypt("student_id", row.student_id_enc!)).toBe(profile.studentId)
  expect(await decrypt("department", row.department_enc!)).toBe(profile.department)
  await expect(decrypt("department", row.name_enc!)).rejects.toThrow()
})

const formulas = ["=CMD|test", "+1", "-2", "@SUM", "\t=1"]
const reason = "QA verification"
const password = "test-password-only"

async function login() {
  bindings.ADMIN_PASSWORD_HASH = await hashAdminPassword(password, Number(env.PBKDF2_ITERATIONS))
  const body = { password, turnstileToken: "test-admin_login" }
  await denied(request("/api/admin/login", { ...body, password: "incorrect" }), 401, "INVALID_CREDENTIALS")
  const res = await request("/api/admin/login", body)
  expect(res.status).toBe(200)
  const cookie = res.headers.get("Set-Cookie")!
  expect(cookie).toMatch(/^__Host-admin_sid=[\w-]+;/)
  for (const flag of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"]) expect(cookie).toContain(flag)
  const { csrfToken } = await res.json<{ csrfToken: string }>()
  expect(csrfToken).toMatch(/^[a-f0-9]{64}$/)
  return { Cookie: cookie.split(";")[0]!, "X-CSRF-Token": csrfToken }
}

describe("T10 admin controls", () => {
  it.each(formulas)("escapes %j", cell => {
    expect(sanitizeCsvCell(cell)).toBe("'" + cell)
  })
  it("authenticates, requires CSRF and audits a sanitized CSV without personal email", async () => {
    const path = "/api/admin/export"
    await denied(request(path, { reason }), 401, "UNAUTHORIZED")
    const headers = await login()
    await denied(request(path, { reason }, { Cookie: headers.Cookie }), 403, "INVALID_CSRF")
    for (const [i, cell] of formulas.entries()) {
      const res = await sign(await proof(i + email), String(20241234 + i))
      expect(res.status).toBe(201)
      const hash = await env.DB.prepare("SELECT email_hmac FROM signatures ORDER BY rowid DESC LIMIT 1")
        .first<string>("email_hmac")
      const encrypted = await encryptPiiField(env.PII_ENC_KEY, cell, hash + ":enrolled:department")
      await env.DB.prepare("UPDATE signatures SET department_enc = ? WHERE email_hmac = ?").bind(encrypted, hash).run()
    }
    const res = await request(path, { reason }, headers)
    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Type")).toContain("text/csv")
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    const csv = new TextDecoder().decode(bytes.subarray(3))
    const lines = csv.split("\r\n")
    expect(lines[0]).toBe("status,name,student_id,department,email_domain,signed_at")
    expect(lines).toHaveLength(formulas.length + 2)
    for (const [i, cell] of formulas.entries()) {
      expect(lines[i + 1]).toContain(`enrolled,${profile.name},${20241234 + i},'${cell},${preset.emailDomains[0]},`)
    }
    expect(csv).not.toContain(email)
    const logs = await env.DB.prepare("SELECT row_count FROM admin_audit_logs WHERE action = 'EXPORT_CSV'").all()
    expect(logs.results).toEqual([{ row_count: formulas.length }])
  })
  it("requires school-email OTP approval, password step-up and clears signing data on confirmed purge", async () => {
    await signed()
    const headers = await login()
    const reqPath = "/api/admin/purge/request"
    const path = "/api/admin/purge"
    const savedAdminEmail = bindings.ADMIN_EMAIL
    bindings.ADMIN_EMAIL = "attacker@gmail.com"
    await denied(request(reqPath, {}, headers), 503, "ADMIN_EMAIL_UNCONFIGURED")
    bindings.ADMIN_EMAIL = savedAdminEmail

    const countBefore = mail.length
    const otpReq = await request(reqPath, {}, headers)
    expect(otpReq.status).toBe(200)
    const { challengeId, maskedEmail } = await otpReq.json<{ challengeId: string; maskedEmail: string }>()
    expect(maskedEmail).toBe("ad***@" + preset.emailDomains[0])
    expect(mail).toHaveLength(countBefore + 1)
    const purgeMail = await mail[countBefore]!.json<{ to: string[]; text: string; html: string }>()
    expect(purgeMail.to).toEqual(["admin@" + preset.emailDomains[0]])
    expect(purgeMail.text).not.toMatch(/https?:\/\//i)
    const otp = purgeMail.text.match(/파기 승인번호 (\d{6})\b/)?.[1]
    expect(otp).toBeDefined()

    const body = { password, reason, confirmPhrase: "PURGE-ALL-SIGNATURES", approved: true, challengeId, otp: otp! }
    await denied(request(path, { password, reason, confirmPhrase: "PURGE-ALL-SIGNATURES", challengeId, otp: otp! }, headers), 400, "INVALID_REQUEST")
    await denied(request(path, { ...body, approved: false }, headers), 400, "INVALID_REQUEST")
    await denied(request(path, { ...body, password: "incorrect" }, headers), 403, "INVALID_CREDENTIALS")
    await denied(request(path, { ...body, otp: otp === "000000" ? "000001" : "000000" }, headers), 400, "OTP_INVALID")
    expect(await countRows("signatures")).toBe(1)
    const res = await request(path, body, headers)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, purgedSignatures: 1 })
    for (const table of ["otp_challenges", "rate_limits", "daily_quotas", "admin_sessions"]) {
      expect(await countRows(table), table).toBe(0)
    }
    await expectEmpty()
    await denied(request("/api/admin/session", undefined, headers), 401, "UNAUTHORIZED")
  })
  it("binds admin session to IP and revokes prior session on new login", async () => {
    const first = await login()
    expect((await request("/api/admin/session", undefined, first)).status).toBe(200)
    await denied(request("/api/admin/session", undefined, { ...first, "CF-Connecting-IP": "198.51.100.9" }), 401, "UNAUTHORIZED")
    const second = await login()
    await denied(request("/api/admin/session", undefined, first), 401, "UNAUTHORIZED")
    expect((await request("/api/admin/session", undefined, second)).status).toBe(200)
  })
})

type Message = {
  text: string
  html: string
  headers: Record<string, string>
}

async function readMessage(req: Request, provider: Env["EMAIL_PROVIDER"]): Promise<Message> {
  if (provider === "resend") {
    expect(req.headers.get("Authorization")).toBe("Bearer " + bindings.RESEND_API_KEY)
    return req.json<Message>()
  }
  if (provider === "brevo") {
    expect(req.headers.get("api-key")).toBe(bindings.BREVO_API_KEY)
    const data = await req.json<{ textContent: string; htmlContent: string; headers: Message["headers"] }>()
    return { text: data.textContent, html: data.htmlContent, headers: data.headers }
  }
  expect(req.headers.get("Authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=TESTKEY\/\d{8}\/ap-northeast-2\/ses\/aws4_request,/)
  type Simple = {
    Body: { Text: { Data: string }; Html: { Data: string } }
    Headers: { Name: string; Value: string }[]
  }
  const { Content: { Simple } } = await req.json<{ Content: { Simple: Simple } }>()
  return {
    text: Simple.Body.Text.Data, html: Simple.Body.Html.Data,
    headers: Object.fromEntries(Simple.Headers.map(h => [h.Name, h.Value])),
  }
}

describe.each(["resend", "brevo", "ses"] as const)("T11 %s", provider => {
  it("sends one authenticated, link-free message with loop suppression", async () => {
    bindings.EMAIL_PROVIDER = provider
    const id = await challenge()
    expect(mail).toHaveLength(1)
    const req = mail[0]!
    expect(req.method).toBe("POST")
    expect(req.url).toBe(endpoints[provider])
    if (provider === "resend") expect(req.headers.get("Idempotency-Key")).toBe("otp:" + id)
    const message = await readMessage(req, provider)
    expect(message.headers).toMatchObject({
      "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "All", "X-Entity-Ref-ID": id,
    })
    for (const body of [message.text, message.html]) {
      expect(body).toMatch(/\b\d{6}\b/)
      expect(body).not.toMatch(/https?:\/\//i)
    }
  })
  it("rolls back quota and marks SEND_FAILED without retrying a 500", async () => {
    bindings.EMAIL_PROVIDER = provider
    mailStatus = 500
    await denied(request(otpPath, otpBody), 503, "MAIL_UNAVAILABLE")
    expect(mail.map(req => req.url)).toEqual([endpoints[provider]])
    expect((await env.DB.prepare("SELECT count FROM daily_quotas").all()).results).toEqual([{ count: 0 }])
    expect((await env.DB.prepare("SELECT status FROM otp_challenges").all()).results).toEqual([{ status: "SEND_FAILED" }])
  })
})

it("T12 sets strict security headers and exposes only aggregate stats", async () => {
  const res = await request("/api/stats")
  expect(res.status).toBe(200)
  const csp = res.headers.get("Content-Security-Policy")
  expect(csp).toContain("default-src 'none'")
  expect(csp).toContain("worker-src 'none'")
  expect(csp).toContain("manifest-src 'none'")
  expect(csp).toContain("media-src 'none'")
  expect(csp).not.toContain("'unsafe-inline'")
  expect(res.headers.get("Strict-Transport-Security")).toBe("max-age=63072000; includeSubDomains; preload")
  expect(res.headers.get("X-Frame-Options")).toBe("DENY")
  expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff")
  expect(res.headers.get("Referrer-Policy")).toBe("no-referrer")
  expect(res.headers.get("Vary")).toBe("CF-IPCountry")
  expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow")
  const adminRes = await request("/admin")
  expect(adminRes.headers.get("X-Robots-Tag")).toBe("noindex, nofollow")
  const robotsRes = await request("/robots.txt")
  expect(robotsRes.headers.get("Cache-Control")).toBe("public, max-age=3600")
  expect(robotsRes.headers.has("X-Robots-Tag")).toBe(false)
  expect(await res.json()).toEqual({ ...empty, updatedAt: expect.any(Number) })
})

it("T13 records zero-PII security monitoring telemetry and alerts critical webhooks", async () => {
  bindings.ALERT_WEBHOOK_URL = webhookEndpoint
  await denied(request(otpPath, otpBody, { Origin: "https://evil.test" }), 403, "FORBIDDEN_ORIGIN")
  const headers = await login()
  await denied(request("/api/admin/export", { reason }, { Cookie: headers.Cookie }), 403, "INVALID_CSRF")
  const sessionRes = await request("/api/admin/session", undefined, headers)
  expect(sessionRes.status).toBe(200)
  const data = await sessionRes.json<{
    adminEmailMasked: string | null
    webhookConfigured: boolean
    securitySummary: { total24h: number; critical24h: number; byType: Record<string, number> }
    recentSecurityEvents: { eventType: string; severity: string; path: string }[]
  }>()
  expect(data.adminEmailMasked).toBe("ad***@" + preset.emailDomains[0])
  expect(data.webhookConfigured).toBe(true)
  expect(data.securitySummary.byType.ORIGIN_BLOCKED).toBeGreaterThanOrEqual(1)
  expect(data.securitySummary.byType.ADMIN_LOGIN_FAILED).toBeGreaterThanOrEqual(1)
  expect(data.securitySummary.byType.ADMIN_SESSION_REJECTED).toBeGreaterThanOrEqual(1)
  expect(data.securitySummary.critical24h).toBeGreaterThanOrEqual(2)
  expect(webhooks.length).toBeGreaterThanOrEqual(2)
  const alert = await webhooks[0]!.json<{ text: string; content: string; severity: string }>()
  expect(alert.severity).toBe("critical")
  expect(alert.text).toBe(alert.content)
  expect(JSON.stringify(data.recentSecurityEvents)).not.toContain(email)
  bindings.ALERT_WEBHOOK_URL = "https://127.0.0.1/private"
  const privateCheck = await request("/api/admin/session", undefined, headers)
  expect((await privateCheck.json<{ webhookConfigured: boolean }>()).webhookConfigured).toBe(false)
})

it("T14 sends link-free organizer student verification OTP email", async () => {
  await sendOtpEmail(
    { MAIL_FROM: "noreply@assembly.example.org", EMAIL_PROVIDER: "resend", RESEND_API_KEY: "test-resend-key" },
    email,
    "482913",
    "12345678-1234-4123-8123-123456789abc",
    "organizer",
    preset.shortKo,
  )
  expect(mail).toHaveLength(1)
  const sent = await mail[0]!.json<{ subject: string; text: string; html: string; headers: Record<string, string> }>()
  expect(sent.subject).toBe(`[${preset.shortKo}] 개설자(총대) 학생 본인 확인 인증번호`)
  expect(sent.text).toContain("482913")
  expect(sent.text + sent.html).not.toMatch(/https?:\/\/|mailto:/i)
  expect(sent.headers["Auto-Submitted"]).toBe("auto-generated")
})
