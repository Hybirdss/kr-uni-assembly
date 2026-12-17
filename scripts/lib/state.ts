import { createHash, randomUUID, timingSafeEqual } from "node:crypto"
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { pathToFileURL } from "node:url"
import { parseEnv } from "node:util"
import ts from "typescript"
import * as v from "valibot"
import { SiteConfigSchema, UniversityCatalogSchema } from "../../src/shared/schema"

export class Failure extends Error {
  constructor(message: string, readonly code = 1) { super(message) }
}

export function check(value: unknown, message: string): asserts value {
  if (!value) throw new Failure(message)
}

export const read = (path: string) => readFileSync(path, "utf8")
export function atomic(path: string, data: unknown) {
  const temp = path + "." + randomUUID()
  try {
    writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" })
    renameSync(temp, path)
  } finally {
    if (existsSync(temp)) unlinkSync(temp)
  }
}

type Phase = "INIT" | "PRESET_SELECTED" | "PRESET_APPLIED" | "ORGANIZER_VERIFIED" | "CF_PROVISIONED" | "VERIFIED_LOCAL" | "DEPLOYED" | "VERIFIED_LIVE" | "VERIFIED_LIVE_GEO_ONLY" | "HANDOVER_READY" | "PURGED"
export interface State {
  phase: Phase
  verified_tree_sha256?: string | null
  presetId?: string
  customDomain?: string
  accountId?: string
  organizer_verified_preset?: string
  organizer_verified_domain?: string
  organizer_verified_email_sha256?: string
  organizer_verified_at?: string
}
export const organizerEmailHash = (presetId: string, canonicalEmail: string) =>
  createHash("sha256").update("organizer:" + presetId + ":" + canonicalEmail).digest("hex")
export function verifyOrganizerReceipt(presetId: string, canonicalEmail?: string, current = state()) {
  const hash = current.organizer_verified_email_sha256
  check(current.organizer_verified_preset === presetId && typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash),
    "Organizer student verification required. Run npm run verify:organizer")
  if (canonicalEmail !== undefined) {
    const expected = organizerEmailHash(presetId, canonicalEmail)
    check(timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(expected, "hex")),
      "ADMIN_EMAIL must match the school email verified by npm run verify:organizer")
  }
}
const statePath = ".deploy-state.json"
export function state(): State {
  return existsSync(statePath) ? JSON.parse(read(statePath)) : { phase: "INIT" }
}
export function update(phase: Phase, changes: Partial<Omit<State, "phase">> = {}) {
  const { presetId, customDomain } = config()
  atomic(statePath, { ...state(), presetId, customDomain, ...changes, phase })
}

export function files(path: string): string[] {
  const stat = lstatSync(path)
  if (stat.isDirectory()) return readdirSync(path).flatMap(name => files(path + "/" + name))
  check(stat.isFile(), "Unexpected link or special file in deployment tree")
  return [path]
}

export function computeVerifiedTreeHash() {
  const hash = createHash("sha256")
  for (const path of ["src", "public", "migrations", "site.config.json", "wrangler.jsonc", "package.json"].flatMap(files).sort()) {
    const bytes = readFileSync(path)
    hash.update(JSON.stringify([path, bytes.length])).update(bytes)
  }
  return hash.digest("hex")
}

export function config() {
  check(existsSync("site.config.json"), "Missing site.config.json")
  const parsed = v.safeParse(SiteConfigSchema, JSON.parse(read("site.config.json")))
  check(parsed.success, "Invalid site.config.json or prohibited mailFrom")
  const site = parsed.output
  const host = site.mailFrom.split("@")[1]!.toLowerCase()
  const catalog = v.parse(UniversityCatalogSchema, JSON.parse(read("data/universities.kr.json")))
  check(catalog.universities.some(p => p.presetId === site.presetId), "Unknown preset")
  const domains = catalog.universities.flatMap(p => [p.homepageDomain, ...p.emailDomains, ...(p.excludedStaffDomains ?? [])])
  check(!/\.(edu|ac\.kr)$/.test(host) && !domains.concat(site.extraEmailDomains).some(d => host === d || host.endsWith("." + d)), "University mailFrom forbidden")
  return site
}

export function checkIgnore() {
  const required = [".env*", ".dev.vars", ".secrets*", ".handover*", ".deploy-state.json", "wrangler.jsonc", "custom/logo.*"]
  const lines = read(".gitignore").split(/\r?\n/).map(s => s.trim().replace(/^\//, ""))
  const exceptions = lines.filter(s => s.startsWith("!") && s !== "!.env.example")
  check(required.every(rule => lines.includes(rule)) && !exceptions.some(s =>
    /^!\/?(?:[?*]|\.(?:env|dev|secrets|handover|deploy-state)|wrangler|custom)/.test(s)), "Unsafe .gitignore")
}

export const workerName = (id: string) => "kr-uni-assembly-" + id
export const testKey = /^(?:[123]x0000|REPLACE|test|dummy)/i
export function template(file = "wrangler.template.jsonc") {
  const parsed = ts.parseConfigFileTextToJson(file, read(file))
  check(!parsed.error && parsed.config, "Invalid Wrangler JSONC")
  return parsed.config as {
    compatibility_flags?: string[], account_id?: string,
    name: string, workers_dev: boolean, preview_urls: boolean, assets: { run_worker_first: boolean },
    vars: Record<string, string>, d1_databases: { database_id: string, database_name: string, binding: string }[]
  }
}
export function target() {
  const site = config()
  const w = template("wrangler.jsonc")
  check(!w.account_id || w.account_id === process.env.CLOUDFLARE_ACCOUNT_ID, "Wrangler account mismatch")
  const db = w.d1_databases[0]
  check(w.name === workerName(site.presetId) && w.vars.APP_ORIGIN === "https://" + site.customDomain &&
    w.vars.EMAIL_PROVIDER === site.emailProvider && w.vars.MAIL_FROM === site.mailFrom &&
    db?.binding === "DB" && db.database_name === w.name + "-db" && /^[\w-]+$/.test(db.database_id) &&
    !db.database_id.startsWith("REPLACE"), "Worker or D1 target mismatch")
  return { site, w, db }
}

export function run(command: "npm" | "npx", ...args: string[]) {
  const result = spawnSync(command, args, { env: { ...process.env, CI: "true" }, stdio: "pipe" })
  check(result.status === 0, [command, ...args.slice(0, 3)].join(" ") + " failed")
}
export function migrate(name: string) {
  run("npx", "wrangler", "d1", "migrations", "apply", name, "--remote")
}

export function localSecrets(): Record<string, string | undefined> {
  const path = ".secrets.local"
  if (!lstatSync(path, { throwIfNoEntry: false })) return {}
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    check(stat.isFile() && stat.uid === process.getuid?.() && (stat.mode & 0o7777) === 0o600, "Require owned 0600 .secrets.local (chmod 600 .secrets.local)")
    return parseEnv(readFileSync(fd, "utf8"))
  } finally { closeSync(fd) }
}

export function hydrateSecretsEnv() {
  for (const [key, value] of Object.entries(localSecrets())) {
    if (value && !process.env[key]) process.env[key] = value
  }
}

export function report(phase: string, next_action = "", artifacts: object = {}, warnings: string[] = []) {
  return { ok: true, phase, next_action, artifacts, warnings }
}
export function cli(url: string, flags: string[], main: (args: string[]) => Promise<ReturnType<typeof report>>) {
  if (!process.argv[1] || pathToFileURL(process.argv[1]).href !== url) return
  const args = process.argv.slice(2)
  const json = args.includes("--json")
  async function execute() {
    hydrateSecretsEnv()
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!
      check(arg === "--json" || flags.includes(arg), "Unsupported argument")
      if (arg === "--url") check(i === args.indexOf(arg) && args[++i]?.startsWith("https://"), "Expected HTTPS URL")
    }
    return main(args)
  }
  execute().catch(error => {
    process.exitCode = error instanceof Failure ? error.code : 1
    return { ...report("FAILED", error instanceof Failure ? error.message : "Check configuration, permissions and connectivity"), ok: false }
  }).then(result => console.log(json ? JSON.stringify(result) : [result.phase, result.next_action, ...result.warnings, JSON.stringify(result.artifacts)].filter(Boolean).join("\n")))
}
