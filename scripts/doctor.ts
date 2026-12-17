import { verifyAccount } from "./lib/cf-api"
import { check, checkIgnore, cli, config, report, run } from "./lib/state"

cli(import.meta.url, [], async () => {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number)
  check(major > 22 || major === 22 && minor >= 12, "Install Node >=22.12.0")
  checkIgnore()
  const site = config()
  run("npx", "--no-install", "wrangler", "--version")
  const online = Boolean(process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_ACCOUNT_ID)
  if (online) await verifyAccount(site.customDomain)
  return report("DOCTOR", "npm run verify:mail-dns", { node: process.version, online }, online ? [] : ["Cloudflare credentials incomplete, API checks skipped"])
})
