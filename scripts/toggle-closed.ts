import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { check, cli, config, report, run } from "./lib/state"

cli(import.meta.url, ["close", "reopen"], async args => {
  const mode = args.find(a => a === "close" || a === "reopen")
  check(mode, "Usage: npm run close | npm run reopen")
  check(existsSync("wrangler.jsonc"), "wrangler.jsonc가 없습니다. 먼저 npm run launch 로 배포하세요.")
  const site = config()
  const value = mode === "close" ? "1" : "0"
  const raw = readFileSync("wrangler.jsonc", "utf8")
  const pattern = /("SIGNATURES_CLOSED"\s*:\s*")([01])(")/
  check(pattern.test(raw), 'wrangler.jsonc에 "SIGNATURES_CLOSED" 항목이 없습니다.')
  const updated = raw.replace(pattern, `$1${value}$3`)
  writeFileSync("wrangler.jsonc", updated)
  run("npm", "run", "deploy", "--", "--record-verified")
  run("npm", "run", "deploy")
  return report(
    mode === "close" ? "SIGNATURES_CLOSED" : "SIGNATURES_OPEN",
    mode === "close" ? "서명 접수가 마감되었습니다. /admin에서 명부(signatures.csv)를 내려받으세요." : "서명 접수가 다시 열렸습니다.",
    { presetId: site.presetId, customDomain: site.customDomain, signaturesClosed: value === "1" },
  )
})
