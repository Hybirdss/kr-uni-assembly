import { createPublicKey } from "node:crypto"
import { check, cli, config, report } from "./lib/state"

const multiTld = /(?:^|\.)(?:co|or|ne|re|pe|go|ac|hs|ms|es|sc|kg|mil|org|net|com|edu|gov)\.[a-z]{2}$/
function apexDomain(host: string) {
  const labels = host.split(".")
  const take = multiTld.test(host) ? 3 : 2
  return labels.length >= take ? labels.slice(-take).join(".") : null
}

async function dns(name: string, type: "TXT" | "MX") {
  const url = new URL("https://cloudflare-dns.com/dns-query")
  url.search = new URLSearchParams({ name, type }).toString()
  const response = await fetch(url, { headers: { Accept: "application/dns-json" }, signal: AbortSignal.timeout(15000), redirect: "error" })
  const data: { Status: number, Answer?: { type: number, data: string }[] } = await response.json()
  check(response.ok && [0, 3].includes(data.Status), "DNS lookup failed")
  return (data.Answer ?? []).filter(a => a.type === (type === "TXT" ? 16 : 15)).map(a => a.data.replace(/"\s*"|^"|"$/g, "").trim())
}

function rsa(txt: string) {
  const key = /(?:^|;)\s*p\s*=\s*([^;]+)/i.exec(txt)?.[1]
  const algorithm = /(?:^|;)\s*k\s*=\s*([^;]*)/i.exec(txt)?.[1]?.trim().toLowerCase()
  if (!key || (algorithm !== undefined && algorithm !== "rsa")) return false
  try {
    return createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" }).asymmetricKeyType === "rsa"
  } catch { return false }
}

cli(import.meta.url, ["--dry-run"], async args => {
  const { mailFrom, emailProvider } = config()
  const domain = mailFrom.split("@")[1]!.toLowerCase()
  const apex = apexDomain(domain)
  check(apex, "Invalid mail domain")
  const dry = args.includes("--dry-run")
  if (!dry) {
    const include = { resend: ["amazonses.com", "resend.com"], ses: ["amazonses.com"], brevo: ["spf.brevo.com", "spf.sendinblue.com"] }[emailProvider]
    const selectors = (process.env.DKIM_SELECTORS ?? { resend: "resend", brevo: "mail,brevo1,brevo2", ses: "ses" }[emailProvider]).split(",")
    check(selectors.every(s => /^[\w-]{1,63}$/.test(s)), "Check DKIM_SELECTORS")
    const hosts = [...new Set([domain, apex])]
    const txt = await Promise.all(hosts.map(h => dns(h, "TXT")))
    const spf = txt.map(records => records.filter(r => /^v=spf1\b/i.test(r)))
    check(spf.every(records => records.length <= 1), "Duplicate SPF")
    const record = spf[0]?.[0]
    const terms = record?.toLowerCase().split(/\s+/) ?? []
    const terminal = terms.pop()
    check(terminal && ["-all", "~all"].includes(terminal) && !terms.some(t => /^[+?~-]?all$/.test(t)), "Check SPF policy")
    check(terms.some(t => include.some(host => t === "include:" + host || t === "+include:" + host)), "Check SPF provider include")
    const keys = await Promise.all(selectors.map(s => dns(s + "._domainkey." + domain, "TXT")))
    check(keys.some(records => records.some(rsa)), "Check RSA DKIM and DKIM_SELECTORS")
    check((await dns("_dmarc." + apex, "TXT")).filter(t => /^v=DMARC1;/i.test(t)).length === 1, "Check DMARC")
    const mx = await Promise.all(hosts.map(h => dns(h, "MX")))
    check(mx.flat().some(t => /^\d+\s+[^.\s]/.test(t)), "Check MX")
  }
  return report(dry ? "MAIL_CONFIG" : "MAIL_DNS", dry ? "npm run verify:mail-dns" : "npm run cf:provision", { domain, apex })
})
