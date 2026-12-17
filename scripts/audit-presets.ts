import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as v from "valibot"
import { contrastRatio, deriveThemeTokens } from "../src/shared/color-engine"
import {
  IdentityError,
  resolveAllowedEmailDomains,
  validateAndCanonicalizeEmail,
  validateAndCanonicalizeStudentId,
} from "../src/shared/identity"
import { UniversityCatalogSchema } from "../src/shared/schema"

const { universities } = v.parse(UniversityCatalogSchema, JSON.parse(readFileSync("data/universities.kr.json", "utf8")))
assert(universities.length >= 300)
for (const [category, count] of Object.entries({ education: 10, science_tech: 6, industrial: 2 })) {
  assert.equal(universities.filter(p => p.category === category).length, count, category)
}
for (const key of ["presetId", "homepageDomain", "nameKo"] as const) {
  assert.equal(new Set(universities.map(p => p[key])).size, universities.length, "Duplicate " + key)
}

const requiredDomains = {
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
  kangwon: ["gwnu.ac.kr"],
  gnu: ["gntech.ac.kr"],
  gknu: ["anu.ac.kr", "gpc.ac.kr"],
  mokpo: ["dorip.ac.kr"],
  changwon: ["gc.ac.kr", "namhae.ac.kr"],
  wku: ["wkhc.ac.kr"],
  hknu: ["knuw.ac.kr"],
  tukorea: ["kpu.ac.kr"],
}
const byId = new Map(universities.map(p => [p.presetId, p]))
for (const [id, domains] of Object.entries({ ...requiredDomains, ...mergers })) {
  const preset = byId.get(id)
  assert(preset, id)
  for (const domain of domains) {
    assert(preset.emailDomains.includes(domain), id + " missing " + domain)
    if (Object.hasOwn(mergers, id)) {
      assert(preset.mergedLegacyNames?.length, id)
      assert.equal(preset.domainPolicies[domain]?.role, "merged_legacy", id)
    }
  }
  if (["dongguk", "skku", "yu", "hongik"].includes(id)) {
    const identities = domains.map(d => validateAndCanonicalizeEmail("u.ser@" + d, preset).canonical)
    assert.equal(new Set(identities).size, 1, id)
  }
}

for (const preset of universities) {
  const { presetId, studentIdRule: { samples } } = preset
  const allowed = resolveAllowedEmailDomains(preset)
  assert.equal(allowed.size, preset.emailDomains.length, presetId)
  for (const domain of preset.emailDomains) {
    const result = validateAndCanonicalizeEmail("A.B@" + domain, preset, allowed)
    assert.equal(result.domain, domain)
    if (preset.domainPolicies[domain]?.mxProvider === "google") assert(result.canonical.startsWith("ab@"))
  }
  for (const domain of preset.excludedStaffDomains ?? []) {
    assert.throws(() => validateAndCanonicalizeEmail("test@" + domain, preset), { status: 422, message: "STAFF_DOMAIN_EXCLUDED" })
  }
  for (const sample of [samples.validEnrolled, samples.validAlumni]) {
    assert.equal(validateAndCanonicalizeStudentId(sample, preset), sample.toUpperCase().replace(/[ -]/g, ""), presetId)
  }
  for (const sample of samples.invalid) {
    assert.throws(() => validateAndCanonicalizeStudentId(sample, preset), IdentityError, presetId + " accepted " + sample)
  }

  const t = deriveThemeTokens(preset.brandColor)
  const pairs: [string, string, number][] = [
    [t.heroStart, "#FFFFFF", 7],
    [t.heroEnd, "#FFFFFF", 8.5],
    [t.primary, t.onPrimary, 4.6],
    [t.ink, "#F8FAFC", 5.5],
    [t.ink, t.surfaceTint, 4.6],
    [t.focusRing, "#FFFFFF", 3.2],
    [t.focusRing, "#F8FAFC", 3.2],
    [t.accent, t.heroStart, 3.2],
  ]
  for (const [a, b, minimum] of pairs) {
    assert(contrastRatio(a, b) >= minimum, presetId + " insufficient contrast " + a + " / " + b)
  }
}

console.log("Verified " + universities.length + " university presets")
