import { createHash, randomBytes } from "node:crypto"
import { closeSync, constants, fstatSync, ftruncateSync, lstatSync, openSync, readFileSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { parseEnv } from "node:util"
import { createInterface } from "node:readline/promises"
import * as v from "valibot"
import { hashAdminPassword } from "../src/server/lib/crypto"
import { safeWebhookUrl } from "../src/server/lib/monitor"
import { resolveAllowedEmailDomains, validateAndCanonicalizeEmail } from "../src/shared/identity"
import { UniversityCatalogSchema } from "../src/shared/schema"
import { account, api } from "./lib/cf-api"
import { check, checkIgnore, cli, read, report, target, testKey, verifyOrganizerReceipt } from "./lib/state"

export function localSecrets() {
  const path = ".secrets.local"
  if (!lstatSync(path, { throwIfNoEntry: false })) return {}
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    check(stat.isFile() && stat.uid === process.getuid?.() && (stat.mode & 0o7777) === 0o600, "Require owned 0600 .secrets.local")
    return parseEnv(readFileSync(fd, "utf8"))
  } finally { closeSync(fd) }
}

export async function prompt(key: string) {
  check(process.stdin.isTTY && process.stderr.isTTY, "Provide credentials in 0600 .secrets.local or use a TTY")
  const input = createInterface({ input: process.stdin, output: process.stderr, terminal: false })
  const stty = (mode: string) => spawnSync("stty", [mode], { stdio: ["inherit", "pipe", "pipe"], env: { ...process.env, CI: "true" } })
  const restore = () => { stty("echo") }
  check(stty("-echo").status === 0, "Cannot disable terminal echo")
  process.once("exit", restore)
  const abort = () => process.exit(1)
  process.once("SIGINT", abort)
  process.once("SIGTERM", abort)
  try {
    return (await input.question(key + " (hidden) ")).trim()
  } finally {
    restore()
    input.close()
    process.off("exit", restore)
    process.off("SIGINT", abort)
    process.off("SIGTERM", abort)
    process.stderr.write("\n")
  }
}

export async function query(sql: "SELECT COUNT(*) AS n FROM signatures" | "DELETE FROM admin_sessions") {
  const { db } = target()
  const result = await api<{ success: boolean, results: { n: number }[] }[]>(account() + "/d1/database/" + db.database_id + "/query", "POST", { sql })
  check(result[0]?.success, "Remote D1 query failed")
  return result[0].results[0]?.n
}
export async function requireEmpty() {
  check(await query("SELECT COUNT(*) AS n FROM signatures") === 0, "Remote signatures must be empty")
}

export async function rotateWidget(key: string) {
  check(/^[\w-]+$/.test(key) && !testKey.test(key), "Invalid Turnstile site key")
  const result = await api<{ secret: string }>(account() + "/challenges/widgets/" + key + "/rotate_secret", "POST", { invalidate_immediately: false })
  check(result.secret, "Turnstile rotation failed")
  return result.secret
}

type Mode = "init" | "reset" | "live" | "pre-launch"
export async function inject(mode: Mode, turnstile?: string) {
  checkIgnore()
  const { w, site } = target()
  const names = await api<{ name: string }[]>(account() + "/workers/scripts/" + w.name + "/secrets")
  const existing = new Set(names.map(s => s.name))
  const patch: Record<string, string> = Object.create(null)
  const rotate = mode === "live" || mode === "pre-launch"
  const reset = mode === "reset" || mode === "pre-launch"
  const dataKeys = ["HMAC_PEPPER", "PII_ENC_KEY"]
  const missing = dataKeys.some(k => !existing.has(k))
  check(mode !== "live" || !missing, "Missing live data keys")
  if (reset) {
    check(process.stdin.isTTY && process.stderr.isTTY, "Interactive TTY approval required for key reset")
    const confirm = createInterface({ input: process.stdin, output: process.stderr })
    try {
      const approved = await confirm.question("데이터 암호화 키를 초기화합니다. 운영자(총대)의 허락을 받았으면 APPROVE 입력: ")
      check(approved.trim() === "APPROVE", "Approval required")
    } finally { confirm.close() }
  }
  if (reset || missing) await requireEmpty()
  const mailKeys = { resend: ["RESEND_API_KEY"], brevo: ["BREVO_API_KEY"], ses: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"] }[site.emailProvider]!
  const needed = [...mailKeys, "ADMIN_EMAIL"].filter(k => rotate || !existing.has(k))
  if (!turnstile && !existing.has("TURNSTILE_SECRET_KEY") && mode !== "pre-launch") needed.push("TURNSTILE_SECRET_KEY")
  const local: Record<string, string | undefined> = localSecrets()
  if (needed.length) {
    const catalog = v.parse(UniversityCatalogSchema, JSON.parse(read("data/universities.kr.json")))
    const uni = catalog.universities.find(p => p.presetId === site.presetId)!
    const allowed = resolveAllowedEmailDomains(uni, site.extraEmailDomains, site.disabledEmailDomains)
    for (const key of needed) {
      const value = local[key] || process.env[key] || await prompt(key)
      check(value && !/[\r\n]/.test(value), "Invalid credential")
      if (key === "ADMIN_EMAIL") {
        const verified = validateAndCanonicalizeEmail(value, uni, allowed)
        verifyOrganizerReceipt(site.presetId, verified.canonical)
        patch[key] = verified.email
      } else {
        patch[key] = value
      }
    }
  }
  const webhook = local.ALERT_WEBHOOK_URL || process.env.ALERT_WEBHOOK_URL
  if (webhook) {
    const safe = safeWebhookUrl(webhook)
    check(safe, "ALERT_WEBHOOK_URL must be a public HTTPS URL")
    patch.ALERT_WEBHOOK_URL = safe
  }
  if (mode === "pre-launch") turnstile = await rotateWidget(w.vars.TURNSTILE_SITE_KEY!)
  if (turnstile) patch.TURNSTILE_SECRET_KEY = turnstile
  for (const key of [...dataKeys, "OTP_PEPPER", "SESSION_PEPPER"]) {
    if (!existing.has(key) || (dataKeys.includes(key) ? reset : rotate)) patch[key] = randomBytes(32).toString("base64url")
  }
  let password: string | undefined
  if (rotate || !existing.has("ADMIN_PASSWORD_HASH")) {
    password = randomBytes(18).toString("base64url")
    patch.ADMIN_PASSWORD_HASH = await hashAdminPassword(password)
  }
  if (Object.keys(patch).length) {
    if (reset || missing) await requireEmpty()
    check(!lstatSync("-", { throwIfNoEntry: false }), "Unexpected file named dash")
    const options = {
      input: JSON.stringify(patch), stdio: "pipe" as const, env: { ...process.env, CI: "true", WRANGLER_LOG: "error", WRANGLER_LOG_SANITIZE: "true" },
    }
    const fd = password ? openSync(".handover.local.json", constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600) : undefined
    try {
      if (fd !== undefined) {
        const stat = fstatSync(fd)
        check(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid?.() && (stat.mode & 0o7777) === 0o600, "Require owned 0600 .handover.local.json")
      }
      let result = spawnSync("npx", ["wrangler", "secret", "bulk", "-"], options)
      if (result.status !== 0 && /ENOENT[^\n]*[\/]-(?:['"]|$)/m.test(result.stderr?.toString() ?? "")) {
        result = spawnSync("npx", ["wrangler", "secret", "bulk"], options)
      }
      check(result.status === 0, "Secret upload failed, verify remote bindings before using handover")
      if (fd !== undefined) {
        ftruncateSync(fd)
        writeFileSync(fd, JSON.stringify({ presetId: site.presetId, adminPassword: password }) + "\n")
      }
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  }
  return Object.entries(patch).map(([key, value]) => ({
    key, sha256_8: createHash("sha256").update(value).digest("hex").slice(0, 8), length: value.length,
  }))
}

cli(import.meta.url, ["--reset-data-keys"], async args =>
  report("SECRETS", "", await inject(args.includes("--reset-data-keys") ? "reset" : "init")))
