import { expect, it } from "vitest"
import * as v from "valibot"
import catalog from "../data/universities.kr.json"
import { contrastRatio, deriveThemeTokens } from "../src/shared/color-engine"
import {
  IdentityError, resolveAllowedEmailDomains, validateAndCanonicalizeEmail, validateAndCanonicalizeStudentId,
} from "../src/shared/identity"
import {
  COMMERCIAL_EMAIL_BLACKLIST, StudentIdRuleSchema, UniversityCatalogSchema, UniversityPresetSchema,
} from "../src/shared/schema"

const { universities } = v.parse(UniversityCatalogSchema, catalog)
const byId = new Map(universities.map(p => [p.presetId, p]))

it("requires strict catalog entries, unique identities and category totals", () => {
  expect(v.is(UniversityCatalogSchema, { ...catalog, unknown: true })).toBe(false)
  expect(v.is(UniversityPresetSchema, { ...universities[0], unknown: true })).toBe(false)
  expect(universities.length).toBeGreaterThanOrEqual(300)
  for (const key of ["presetId", "nameKo", "nameEn", "homepageDomain"] as const) {
    expect(new Set(universities.map(p => p[key])).size, key).toBe(universities.length)
  }
  for (const [category, n] of Object.entries({ education: 10, science_tech: 6, industrial: 2 })) {
    expect(universities.filter(p => p.category === category), category).toHaveLength(n)
  }
})

it("accepts only institutional domains, including when extra domains are configured", () => {
  const commercial = [...COMMERCIAL_EMAIL_BLACKLIST].flatMap(host => [host, "mail." + host])
  for (const p of universities) {
    const allowed = resolveAllowedEmailDomains(p, [...commercial, ...p.excludedStaffDomains ?? []])
    expect(allowed, p.presetId).toEqual(new Set(p.emailDomains))
    for (const domain of p.emailDomains) {
      expect(commercial.some(host => domain === host || domain.endsWith("." + host)), domain).toBe(false)
      const result = validateAndCanonicalizeEmail("A.B@" + domain, p, allowed)
      expect(result.domain).toBe(domain)
      if (p.domainPolicies[domain]?.mxProvider === "google") expect(result.canonical).toMatch(/^ab@/)
    }
    for (const domain of p.excludedStaffDomains ?? []) {
      expect(() => validateAndCanonicalizeEmail("student@" + domain, p))
        .toThrow(expect.objectContaining({ status: 422, message: "STAFF_DOMAIN_EXCLUDED" }))
    }
  }
})

it("rejects unsafe regexes and checks bounded student ID patterns against every sample", () => {
  const rule = universities[0]!.studentIdRule
  for (const regex of ["^(\\d+)+$", "^(a|aa)+$", "^.*$", "^\\d{1,99}$", "\\d{8}"]) {
    expect(v.is(StudentIdRuleSchema, { ...rule, regex }), regex).toBe(false)
  }
  const longInput = "1".repeat(8192) + "x"
  for (const p of universities) {
    const { regex, samples } = p.studentIdRule
    expect(regex, p.presetId).toMatch(/^\^.*\$$/)
    expect(regex, p.presetId).not.toMatch(/[+*]|\)\{|\\[1-9]|\{\d+,\}/)
    expect(new RegExp(regex).test(longInput), p.presetId).toBe(false)
    for (const valid of [samples.validEnrolled, samples.validAlumni]) {
      expect(validateAndCanonicalizeStudentId(valid, p), p.presetId).toBe(valid.toUpperCase().replace(/[ -]/g, ""))
    }
    for (const invalid of samples.invalid) {
      expect(() => validateAndCanonicalizeStudentId(invalid, p), p.presetId + " " + invalid).toThrow(IdentityError)
    }
  }
})

const tierOne = {
  dongguk: ["dgu.ac.kr", "dongguk.edu", "dgu.edu"],
  skku: ["g.skku.edu", "skku.edu"],
  yu: ["yu.ac.kr", "ynu.ac.kr"],
  hongik: ["g.hongik.ac.kr", "mail.hongik.ac.kr", "hongik.ac.kr"],
  ewha: ["ewha.ac.kr", "ewhain.net"],
  inha: ["inha.edu", "office.inha.ac.kr"],
  cnu: ["o.cnu.ac.kr", "cnu.ac.kr"],
  cbnu: ["chungbuk.ac.kr", "cbnu.ac.kr"],
  seoultech: ["seoultech.ac.kr", "g.seoultech.ac.kr"],
}
const mergers = {
  kangwon: ["gwnu.ac.kr"], gnu: ["gntech.ac.kr"], gknu: ["anu.ac.kr", "gpc.ac.kr"],
  mokpo: ["dorip.ac.kr"], changwon: ["gc.ac.kr", "namhae.ac.kr"], wku: ["wkhc.ac.kr"],
  hknu: ["knuw.ac.kr"], tukorea: ["kpu.ac.kr"],
}

it.each(Object.entries(tierOne))("retains Tier-1 domains for %s", (id, domains) => {
  const p = byId.get(id)!
  expect(p.emailDomains).toEqual(expect.arrayContaining(domains))
  if (["dongguk", "skku", "yu", "hongik"].includes(id)) {
    const identities = domains.map(domain => validateAndCanonicalizeEmail("a.b@" + domain, p).canonical)
    expect(new Set(identities).size).toBe(1)
  }
})

it.each(Object.entries(mergers))("retains legacy names and domains for %s", (id, domains) => {
  const p = byId.get(id)!
  expect(p.mergedLegacyNames?.length).toBeGreaterThan(0)
  for (const domain of domains) {
    expect(p.emailDomains).toContain(domain)
    expect(p.domainPolicies[domain]?.role).toBe("merged_legacy")
  }
})

it("meets WCAG contrast targets for every brand and extreme color", () => {
  const extremes = ["#FFCD00", "#F37321", "#8DC63F", "#5BC2E7", "#FFFFFF", "#000000"]
  const colors = universities.map(p => [p.presetId, p.brandColor] as const)
  expect(contrastRatio("#000000", "#FFFFFF")).toBe(21)
  for (const [id, color] of [...colors, ...extremes.map(hex => [hex, hex] as const)]) {
    const t = deriveThemeTokens(color)
    const pairs = [
      [t.heroStart, "#FFFFFF", 7], [t.heroEnd, "#FFFFFF", 8.5],
      [t.primary, t.onPrimary, 4.6], [t.ink, "#F8FAFC", 5.5], [t.ink, t.surfaceTint, 4.6],
      [t.focusRing, "#FFFFFF", 3.2], [t.focusRing, "#F8FAFC", 3.2], [t.accent, t.heroStart, 3.2],
    ] as const
    for (const [a, b, minimum] of pairs) {
      expect(contrastRatio(a, b), id + " " + a + " / " + b).toBeGreaterThanOrEqual(minimum)
    }
  }
})
