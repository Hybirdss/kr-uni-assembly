import { readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import * as v from "valibot"
import { UniversityCatalogSchema, type UniversityPreset } from "../src/shared/schema"

function fold(input: string) {
  return input.normalize("NFKC").toLowerCase().replace(/[\s._-]/g, "")
}

function distance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]!
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]!
      row[j] = Math.min(above + 1, row[j - 1]! + 1, diagonal + Number(a[i - 1] !== b[j - 1]))
      diagonal = above
    }
  }
  return row[b.length]!
}

function score(preset: UniversityPreset, query: string) {
  if (fold(preset.presetId) === query) return 110
  const fields = [preset.nameKo, preset.shortKo, ...preset.aliasesKo, preset.nameEn, ...preset.emailDomains]
  return Math.max(...[preset.presetId, ...fields].map(field => {
    const value = fold(field)
    if (value === query) return 100
    if (value.startsWith(query)) return 85 + query.length / value.length
    if (value.includes(query)) return 75 + query.length / value.length
    if (query.length < 2 || Math.abs(query.length - value.length) > 3) return 0
    const edits = distance(query, value)
    return edits <= Math.min(3, Math.ceil(query.length / 4)) ? 60 - edits : 0
  }))
}

export function searchPresets(rawQuery: string, limit = 5) {
  const query = fold(rawQuery).replace(/^@/, "")
  if (!query) return []
  const catalog = v.parse(UniversityCatalogSchema, JSON.parse(readFileSync("data/universities.kr.json", "utf8")))
  return catalog.universities.map(preset => ({ preset, score: score(preset, query) }))
    .filter(match => match.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ preset, score: s }) => ({
      presetId: preset.presetId, nameKo: preset.nameKo, shortKo: preset.shortKo, nameEn: preset.nameEn,
      homepageDomain: preset.homepageDomain, verifiedLevel: preset.verifiedLevel, emailDomains: preset.emailDomains,
      score: s,
    }))
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2)
  const raw = args.filter(arg => arg !== "--json").join(" ")
  if (!fold(raw).replace(/^@/, "")) throw new Error("Usage: npm run preset:search -- <query> [--json]")
  const matches = searchPresets(raw)
  if (args.includes("--json")) console.log(JSON.stringify(matches))
  else console.table(matches.map(match => ({ ...match, emailDomains: match.emailDomains.join(", ") })))
}
