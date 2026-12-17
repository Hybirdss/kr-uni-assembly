import { randomInt, randomUUID, timingSafeEqual } from "node:crypto"
import { createInterface } from "node:readline/promises"
import * as v from "valibot"
import { sendOtpEmail } from "../src/server/lib/email"
import { resolveAllowedEmailDomains, validateAndCanonicalizeEmail } from "../src/shared/identity"
import { UniversityCatalogSchema } from "../src/shared/schema"
import { localSecrets, prompt } from "./cf-secrets"
import { check, checkIgnore, cli, config, organizerEmailHash, read, report, update } from "./lib/state"

function maskEmail(email: string) {
  const [local = "", domain = ""] = email.split("@")
  return local.slice(0, Math.min(2, local.length)) + "***@" + domain
}

function sameOtp(input: string, expected: string) {
  if (!/^\d{6}$/.test(input)) return false
  return timingSafeEqual(Buffer.from(input, "utf8"), Buffer.from(expected, "utf8"))
}

cli(import.meta.url, [], async () => {
  checkIgnore()
  check(process.stdin.isTTY && process.stderr.isTTY, "Run npm run verify:organizer directly in your local terminal (interactive TTY required)")
  const site = config()
  const catalog = v.parse(UniversityCatalogSchema, JSON.parse(read("data/universities.kr.json")))
  const uni = catalog.universities.find(p => p.presetId === site.presetId)
  check(uni, "Unknown university preset")
  const allowed = resolveAllowedEmailDomains(uni, site.extraEmailDomains, site.disabledEmailDomains)
  const local = localSecrets()
  const secret = async (key: string) => {
    const value = (local[key] || process.env[key] || await prompt(key)).trim()
    check(value && !/[\r\n]/.test(value), "Invalid credential: " + key)
    return value
  }
  const mailEnv = {
    MAIL_FROM: site.mailFrom,
    EMAIL_PROVIDER: site.emailProvider,
    ...(site.emailProvider === "resend" && { RESEND_API_KEY: await secret("RESEND_API_KEY") }),
    ...(site.emailProvider === "brevo" && { BREVO_API_KEY: await secret("BREVO_API_KEY") }),
    ...(site.emailProvider === "ses" && {
      AWS_ACCESS_KEY_ID: await secret("AWS_ACCESS_KEY_ID"),
      AWS_SECRET_ACCESS_KEY: await secret("AWS_SECRET_ACCESS_KEY"),
      AWS_SES_REGION: site.awsRegion,
    }),
  }
  const rawEmail = await secret("ADMIN_EMAIL")
  const identity = validateAndCanonicalizeEmail(rawEmail, uni, allowed)
  const otp = String(randomInt(0, 1_000_000)).padStart(6, "0")
  const challengeId = randomUUID()
  const expiresAt = Date.now() + 300_000
  await sendOtpEmail(mailEnv, identity.email, otp, challengeId, "organizer", uni.shortKo)
  process.stderr.write(`[${uni.nameKo}] 개설자 학생 본인 확인 6자리 인증번호를 ${maskEmail(identity.email)}로 발송했습니다. (유효 5분 · 요청번호 ${challengeId.slice(0, 8)})\n`)
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  let matched = false
  try {
    for (let attempt = 1; attempt <= 5; attempt++) {
      const code = (await rl.question(`학교 메일로 받은 6자리 인증번호 입력 (${attempt}/5): `)).trim()
      check(Date.now() <= expiresAt, "OTP expired. Re-run npm run verify:organizer")
      if (sameOtp(code, otp)) {
        matched = true
        break
      }
      if (attempt < 5) process.stderr.write("인증번호가 일치하지 않습니다. 다시 입력해 주세요.\n")
    }
  } finally { rl.close() }
  check(matched, "Organizer OTP verification failed after 5 attempts")
  const verifiedAt = new Date().toISOString()
  update("ORGANIZER_VERIFIED", {
    organizer_verified_preset: site.presetId,
    organizer_verified_domain: identity.domain,
    organizer_verified_email_sha256: organizerEmailHash(site.presetId, identity.canonical),
    organizer_verified_at: verifiedAt,
  })
  return report("ORGANIZER_VERIFIED", "npm run cf:provision", {
    presetId: site.presetId,
    school: uni.nameKo,
    domain: identity.domain,
    verifiedAt,
  })
})
