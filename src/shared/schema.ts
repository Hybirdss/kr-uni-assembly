import * as v from "valibot"

export const CONSENT_VERSION = "2026-12-v1"
export const COMMERCIAL_EMAIL_BLACKLIST: ReadonlySet<string> = new Set([
  "gmail.com", "googlemail.com", "naver.com", "daum.net", "hanmail.net", "kakao.com",
  "nate.com", "hotmail.com", "hotmail.co.kr", "outlook.com", "live.com", "msn.com",
  "yahoo.com", "yahoo.co.kr", "icloud.com", "me.com", "mac.com", "proton.me",
  "protonmail.com", "aol.com", "mail.com", "korea.com", "dreamwiz.com", "fastmail.com",
  "tistory.com", "qq.com", "163.com", "126.com", "zoho.com", "yandex.com",
])

const text = (max: number) => v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(max))
const presetId = v.pipe(v.string(), v.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/))
const domain = v.pipe(v.string(), v.maxLength(253), v.regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/))
export const EmailDomainSchema = v.pipe(domain, v.check(value =>
  !value.split(".").some(label => label.startsWith("xn--")) &&
  ![...COMMERCIAL_EMAIL_BLACKLIST].some(host => value === host || value.endsWith("." + host))))
const domains = v.pipe(v.array(EmailDomainSchema), v.check(values => new Set(values).size === values.length))
const names = v.array(text(160))
const length = v.pipe(v.number(), v.integer(), v.minValue(6), v.maxValue(12))

export const DomainPolicySchema = v.strictObject({
  role: v.picklist(["primary", "merged_legacy", "student_only", "alumni_legacy", "google_workspace", "m365"]),
  mxProvider: v.picklist(["microsoft", "custom_onprem", "google"]),
  noteKo: v.optional(text(500)),
  localPartSharedGroup: v.optional(v.pipe(v.string(), v.regex(/^[a-z0-9_]+$/))),
})

function safeStudentIdPattern(pattern: string) {
  if (!pattern.startsWith("^") || !pattern.endsWith("$")) return false
  const body = pattern.slice(1, -1)
  const grouped = body.startsWith("(") && body.endsWith(")")
  if (!grouped && body.includes("|")) return false
  const branches = grouped ? body.slice(1, -1).split("|") : [body]
  return branches.every(branch => {
    const digits = branch.replace(/^\[A-Za-z\]/, "")
    return digits.split("-?").every(part => {
      if (part === "\\d") return true
      const match = /^\\d\{([1-9]\d?)(?:,([1-9]\d?))?\}$/.exec(part)
      if (!match) return false
      const min = Number(match[1])
      const max = Number(match[2] ?? match[1])
      return min <= max && max <= 12
    })
  })
}

export const StudentIdRuleSchema = v.pipe(v.strictObject({
  minLen: length,
  maxLen: length,
  regex: v.pipe(text(160), v.check(safeStudentIdPattern, "Unsupported student ID pattern")),
  allowLetters: v.boolean(),
  allowHyphenInput: v.boolean(),
  placeholder: text(100),
  hintKo: text(500),
  samples: v.strictObject({
    validEnrolled: text(32),
    validAlumni: text(32),
    invalid: v.pipe(v.array(v.string()), v.nonEmpty()),
  }),
}), v.check(rule => rule.minLen <= rule.maxLen))

export const UniversityPresetSchema = v.pipe(v.strictObject({
  presetId,
  nameKo: text(160),
  nameEn: text(200),
  shortKo: text(80),
  initials: text(32),
  aliasesKo: names,
  category: v.picklist(["general", "college", "education", "science_tech", "industrial"]),
  homepageDomain: domain,
  emailDomains: v.pipe(domains, v.nonEmpty()),
  domainPolicies: v.record(EmailDomainSchema, DomainPolicySchema),
  brandColor: v.pipe(v.string(), v.regex(/^#[0-9a-fA-F]{6}$/)),
  studentIdRule: StudentIdRuleSchema,
  verifiedLevel: v.picklist(["catalog_verified", "needs_domain_confirm"]),
  mergedLegacyNames: v.optional(names),
  excludedStaffDomains: v.optional(domains),
}), v.check(p => Object.keys(p.domainPolicies).length === p.emailDomains.length &&
  p.emailDomains.every(d => Object.hasOwn(p.domainPolicies, d) && !p.excludedStaffDomains?.includes(d))))

export const UniversityCatalogSchema = v.strictObject({
  schemaVersion: v.literal(1),
  kediBaselineYear: v.pipe(v.string(), v.regex(/^\d{4}-\d{4}$/)),
  universities: v.pipe(v.array(UniversityPresetSchema), v.nonEmpty()),
})

export const SiteConfigSchema = v.strictObject({
  presetId,
  agendaTitle: text(200),
  agendaSummary: v.pipe(v.string(), v.trim(), v.maxLength(2000)),
  agendaItems: v.optional(v.pipe(v.array(text(200)), v.maxLength(6)), []),
  organizerName: text(160),
  representative: text(100),
  privacyOfficer: text(160),
  thirdPartyRecipient: text(200),
  emailProvider: v.picklist(["resend", "brevo", "ses"]),
  awsRegion: v.pipe(v.string(), v.regex(/^[a-z]{2}(?:-[a-z]+)+-\d+$/)),
  mailFrom: v.pipe(text(254), v.email(), v.check(value => !value.toLowerCase().endsWith(".ac.kr"))),
  customDomain: domain,
  d1Plan: v.picklist(["free", "paid"]),
  retentionMaxDays: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(180)),
  extraEmailDomains: domains,
  disabledEmailDomains: domains,
  handoffContact: v.pipe(v.string(), v.maxLength(254)),
  repoUrl: v.union([v.literal(""), v.pipe(v.string(), v.url(), v.startsWith("https://"))]),
})

const email = v.pipe(v.string(), v.transform(value => value.normalize("NFKC").trim()), v.maxLength(254), v.email())
const turnstileToken = text(2048)
const proof = {
  email,
  challengeId: text(128),
  otp: v.pipe(v.string(), v.regex(/^\d{6}$/)),
}
const reason = v.pipe(v.string(), v.trim(), v.minLength(5), v.maxLength(200))
const adminPassword = v.pipe(v.string(), v.minLength(8), v.maxLength(128))
export const OtpRequestSchema = v.strictObject({ email, turnstileToken })
export const SignSchema = v.strictObject({
  ...proof,
  name: text(80),
  department: text(120),
  studentId: text(32),
  status: v.picklist(["enrolled", "alumni"]),
  consentCollect: v.literal(true),
  consentThirdParty: v.literal(true),
  consentVersion: v.literal(CONSENT_VERSION),
})
export const WithdrawRequestSchema = v.strictObject({ email, turnstileToken })
export const WithdrawConfirmSchema = v.strictObject(proof)
export const AdminLoginSchema = v.strictObject({
  password: v.pipe(v.string(), v.nonEmpty(), v.maxLength(128)),
  turnstileToken,
})
export const AdminExportSchema = v.strictObject({ reason })
export const AdminPurgeSchema = v.strictObject({
  reason, password: adminPassword, confirmPhrase: v.literal("PURGE-ALL-SIGNATURES"),
  approved: v.literal(true), challengeId: text(128), otp: v.pipe(v.string(), v.regex(/^\d{6}$/)),
})

export type DomainPolicy = v.InferOutput<typeof DomainPolicySchema>
export type StudentIdRule = v.InferOutput<typeof StudentIdRuleSchema>
export type UniversityPreset = v.InferOutput<typeof UniversityPresetSchema>
export type UniversityCatalog = v.InferOutput<typeof UniversityCatalogSchema>
export type SiteConfig = v.InferOutput<typeof SiteConfigSchema>
export type OtpRequest = v.InferOutput<typeof OtpRequestSchema>
export type Sign = v.InferOutput<typeof SignSchema>
export type WithdrawRequest = v.InferOutput<typeof WithdrawRequestSchema>
export type WithdrawConfirm = v.InferOutput<typeof WithdrawConfirmSchema>
export type AdminLogin = v.InferOutput<typeof AdminLoginSchema>
export type AdminExport = v.InferOutput<typeof AdminExportSchema>
export type AdminPurge = v.InferOutput<typeof AdminPurgeSchema>
