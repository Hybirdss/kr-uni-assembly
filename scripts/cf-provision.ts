import { existsSync } from "node:fs"
import { inject, rotateWidget } from "./cf-secrets"
import { gate, validateProduction, verifyTree } from "./deploy"
import { account, api, ApiError, list, verifyAccount } from "./lib/cf-api"
import { atomic, check, checkIgnore, cli, config, migrate, read, report, run, template, testKey, update, workerName } from "./lib/state"

interface Rule { id: string, ref?: string, description?: string }
interface Ruleset { id: string, rules: Rule[] }
async function merge(zone: string, phase: string, limit: number, ref: string, expression: string) {
  const root = "/zones/" + zone + "/rulesets"
  const entry = root + "/phases/" + phase + "/entrypoint"
  const rule = {
    ref, description: ref, expression, action: "block", enabled: true,
    ...(phase === "http_ratelimit" ? { ratelimit: {
      characteristics: ["cf.colo.id", "ip.src"], period: 10, requests_per_period: 6, mitigation_timeout: 10,
    } } : {}),
  }
  const lookup = () => api<Ruleset>(entry).catch(error => {
    if (error instanceof ApiError && error.status === 404) return undefined
    throw error
  })
  const set = await lookup()
  if (!set) {
    await api(entry, "PUT", { rules: [rule] }, async () => {
      check(!await lookup(), "WAF entrypoint changed. Re-run provisioning")
    })
    return
  }
  const matches = set.rules.filter(r => r.ref === ref || r.description === ref)
  check(matches.length <= 1 && set.id, "Ambiguous WAF ruleset")
  const path = root + "/" + set.id + "/rules"
  const existing = matches[0]
  if (existing) {
    check(existing.id, "Missing WAF rule ID")
    await api(path + "/" + existing.id, "PATCH", { ...rule, position: { index: 1 } })
  } else {
    check(set.rules.length < limit, "No free rule slot in " + phase)
    await api(path, "POST", { ...rule, position: { index: 1 } }, async () => {
      check(JSON.stringify(await lookup()) === JSON.stringify(set), "WAF rules changed. Re-run provisioning")
    })
  }
}

interface Widget { name: string, sitekey: string, domains: string[], mode: string, secret?: string }
async function widget(id: string, host: string, rotate: boolean) {
  const path = account() + "/challenges/widgets"
  const desired = { name: "kr-uni-assembly:" + id, mode: "managed", domains: [host] }
  const matches = (await list<Widget>(path)).filter(item => item.name === desired.name)
  check(matches.length <= 1, "Ambiguous Turnstile widget")
  const current = matches[0]
  const item = current ?? await api<Widget>(path, "POST", desired)
  const key = item.sitekey
  check(key && /^[\w-]+$/.test(key) && !testKey.test(key), "Invalid Turnstile key")
  if (current && (current.mode !== desired.mode || current.domains.length !== 1 || current.domains[0] !== host)) {
    await api(path + "/" + key, "PUT", desired)
  }
  const secret = current ? rotate ? await rotateWidget(key) : undefined : item.secret
  check(current || secret, "Missing new widget secret, retry with --rotate-turnstile-secret")
  return { key, secret }
}

cli(import.meta.url, ["--dry-run", "--rotate-turnstile-secret", "--allow-workers-dev-staging"], async args => {
  checkIgnore()
  const site = config()
  const { presetId, customDomain } = site
  const generated = "src/generated/preset.ts"
  check(existsSync(generated) && read(generated).includes("export const siteConfig: SiteConfig = " + JSON.stringify(site, null, 2)), "Run npm run preset:apply")
  check(!customDomain.endsWith(".localhost") && !customDomain.startsWith("localhost."), "Forbidden production hostname")
  const w = template()
  const staging = args.includes("--allow-workers-dev-staging")
  check(w.assets.run_worker_first === true && w.workers_dev === false && w.preview_urls === false, "Unsafe Wrangler template")
  w.name = workerName(presetId)
  const dbName = w.name + "-db"
  const artifacts = { worker: w.name, database: dbName, customDomain }
  const dry = args.includes("--dry-run")
  if (dry && !(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN)) {
    return report("DRY_RUN", "Set Cloudflare credentials", artifacts, ["Offline. Account, zone and quota unchecked."])
  }
  const zone = await verifyAccount(customDomain)
  const base = account()
  check(!w.account_id || w.account_id === process.env.CLOUDFLARE_ACCOUNT_ID, "Wrangler account mismatch")
  const subdomain = base + "/workers/scripts/" + w.name + "/subdomain"
  const previous = await api<{ enabled: boolean }>(subdomain).catch(error => {
    if (error instanceof ApiError && error.status === 404) return undefined
    throw error
  })
  check(!previous?.enabled || staging, "Existing workers.dev exposure. Use --allow-workers-dev-staging to migrate staging to a locked custom domain")
  const databases = base + "/d1/database"
  type Database = { name: string, uuid: string }
  const all = await list<Database>(databases)
  const existing = all.find(d => d.name === dbName)
  check(existing || all.length < 10, "D1 quota exhausted")
  if (dry) return report("DRY_RUN", "npm run cf:provision", artifacts)
  if (previous?.enabled) await api(subdomain, "POST", { enabled: false, previews_enabled: false })
  const db = existing ?? await api<Database>(databases, "POST", { name: dbName, primary_location_hint: "apac" })
  check(db.name === dbName && db.uuid, "Invalid D1 response")
  Object.assign(w.d1_databases[0]!, { database_name: dbName, database_id: db.uuid })
  Object.assign(w.vars, { APP_ORIGIN: "https://" + customDomain, MAIL_FROM: site.mailFrom, EMAIL_PROVIDER: site.emailProvider, AWS_SES_REGION: site.awsRegion })
  atomic("wrangler.jsonc", w)
  migrate(dbName)
  const { key, secret } = await widget(presetId, customDomain, args.includes("--rotate-turnstile-secret"))
  w.vars.TURNSTILE_SITE_KEY = key
  atomic("wrangler.jsonc", w)
  const host = 'http.host eq "' + customDomain + '"'
  await merge(zone, "http_request_firewall_custom", 5, w.name + "-kr", '(' + host + ' and ip.src.country ne "KR")')
  const paths = '"/api/otp/request" "/api/sign" "/api/withdraw/request" "/api/withdraw/confirm" "/api/admin/login" "/api/admin/purge/request" "/api/admin/purge"'
  await merge(zone, "http_ratelimit", 1, w.name + "-auth", '(' + host + ' and http.request.uri.path in {' + paths + '})')
  validateProduction()
  const hash = gate()
  verifyTree(hash)
  run("npx", "wrangler", "deploy")
  const secrets = await inject("init", secret)
  await api(subdomain, "POST", { enabled: false, previews_enabled: false })
  await api(base + "/workers/domains", "PUT", { hostname: customDomain, service: w.name, environment: "production", zone_id: zone })
  update("CF_PROVISIONED", { accountId: base.slice("/accounts/".length), verified_tree_sha256: hash })
  return report("CF_PROVISIONED", "npm run deploy", { ...artifacts, secrets }, staging ? ["Production template keeps workers.dev disabled"] : [])
})
