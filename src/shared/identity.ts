import * as v from "valibot"
import { EmailDomainSchema, type UniversityPreset } from "./schema"

export class IdentityError extends Error {
  readonly status = 422
}

function normalize(value: string) {
  return value.normalize("NFKC").trim().toLowerCase()
}

export function resolveAllowedEmailDomains(
  preset: UniversityPreset,
  extraEmailDomains: readonly string[] = [],
  disabledEmailDomains: readonly string[] = [],
): ReadonlySet<string> {
  const blocked = new Set([...disabledEmailDomains, ...preset.excludedStaffDomains ?? []].map(normalize))
  return new Set([...preset.emailDomains, ...extraEmailDomains].map(normalize)
    .filter(domain => !blocked.has(domain) && v.is(EmailDomainSchema, domain)))
}

export function validateAndCanonicalizeEmail(
  input: string,
  preset: UniversityPreset,
  allowed = resolveAllowedEmailDomains(preset),
) {
  const email = normalize(input)
  const parts = email.split("@")
  const [local, domain] = parts
  if (parts.length !== 2 || !local || !domain || email.length > 254 || local.length > 64 ||
    !/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(local) || email.includes("xn--") ||
    !v.is(EmailDomainSchema, domain)) throw new IdentityError("INVALID_EMAIL")
  if (preset.excludedStaffDomains?.includes(domain)) throw new IdentityError("STAFF_DOMAIN_EXCLUDED")
  if (!allowed.has(domain)) throw new IdentityError("EMAIL_DOMAIN_NOT_ALLOWED")

  const policy = preset.domainPolicies[domain]
  const group = policy?.localPartSharedGroup
  const google = policy?.mxProvider === "google" || (group && Object.values(preset.domainPolicies)
    .some(other => other.localPartSharedGroup === group && other.mxProvider === "google"))
  const canonicalLocal = google ? local.replaceAll(".", "") : local
  return { email, domain, canonical: canonicalLocal + "@" + (group ?? domain) }
}

export function validateAndCanonicalizeStudentId(input: string, preset: UniversityPreset) {
  const rule = preset.studentIdRule
  const formatted = input.normalize("NFKC").toUpperCase().replaceAll(" ", "")
  const id = formatted.replaceAll("-", "")
  if (id.length < Math.max(6, rule.minLen) || id.length > Math.min(12, rule.maxLen) ||
    !(rule.allowLetters ? /^[A-Z0-9]+$/ : /^\d+$/).test(id) ||
    /^(.)\1+$/.test(id) || "01234567890123456789".includes(id) || "98765432109876543210".includes(id)) {
    throw new IdentityError("INVALID_STUDENT_ID")
  }
  const pattern = new RegExp(rule.regex)
  if (!pattern.test(id) || (rule.allowHyphenInput && !pattern.test(formatted))) {
    throw new IdentityError("INVALID_STUDENT_ID")
  }
  return id
}

function cleanText(value: string) {
  return value.normalize("NFKC").replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "").trim().replace(/ +/g, " ")
}

export function validatePersonName(value: string) {
  const name = cleanText(value)
  if (name.length < 2 || name.length > 80 || !/^\p{L}[\p{L}\p{M} '’·.-]*$/u.test(name)) {
    throw new IdentityError("INVALID_NAME")
  }
  return name
}

export function validateDepartment(value: string) {
  const department = cleanText(value)
  if (department.length < 2 || department.length > 120 || !/\p{L}/u.test(department) ||
    !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &·.,'’()/_+-]*$/u.test(department)) throw new IdentityError("INVALID_DEPARTMENT")
  return department
}
