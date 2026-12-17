import { check, cli, config, report, update } from "./lib/state"

async function get(url: string, init: RequestInit = {}) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(15000), redirect: "manual" })
}

function strictCsp(policy: string) {
  const directives = policy.toLowerCase().split(";").map(item => item.trim().split(/\s+/))
  const sources = (key: string) => directives.find(parts => parts[0] === key)?.slice(1)
  const none = (key: string) => sources(key)?.join(" ") === "'none'"
  return !/unsafe-inline|unsafe-eval/i.test(policy) && none("default-src") && none("object-src") &&
    none("base-uri") && none("frame-ancestors") && sources("script-src")?.includes("'self'") &&
    directives.filter(d => d[0]?.startsWith("script-src")).every(d =>
      d.slice(1).every(v => ["'self'", "'none'", "https://challenges.cloudflare.com"].includes(v)))
}

cli(import.meta.url, ["--url"], async args => {
  const origin = "https://" + config().customDomain
  const supplied = args.indexOf("--url")
  if (supplied >= 0) check(new URL(args[supplied + 1]!).href === origin + "/", "URL must match configured HTTPS origin")
  const trace = await get("https://www.cloudflare.com/cdn-cgi/trace")
  const loc = /^loc=([A-Z]{2})\r?$/m.exec(await trace.text())?.[1]
  check(trace.status === 200 && loc && loc !== "XX", "Unable to determine verification country")
  if (loc !== "KR") {
    for (const path of ["/", "/api/stats"]) {
      const r = await get(origin + path)
      check(r.status === 403 && r.headers.get("X-Geo-Block") === "fail-closed", "Geo-block verification failed on " + path)
    }
    update("VERIFIED_LIVE_GEO_ONLY")
    return report("VERIFIED_LIVE_GEO_ONLY", "npm run verify:live -- --url " + origin + " --json", { loc }, ["한국 거주 운영자가 국내에서 위 명령을 실행하세요."])
  }
  const root = await get(origin + "/")
  check(root.status === 200 && strictCsp(root.headers.get("content-security-policy") ?? ""), "Check root status and CSP")
  check((await get(origin + "/robots.txt")).status === 200, "Check robots.txt")
  check((await get(origin + "/sitemap.xml")).status === 200, "Check sitemap.xml")
  check((await get(origin + "/api/health")).status === 200, "Check health")
  const stats = await get(origin + "/api/stats")
  check(stats.status === 200, "Check stats")
  const data = await stats.json<Record<string, unknown>>()
  const keys = ["total", "enrolled", "alumni", "updatedAt"]
  check(data && Object.keys(data).length === keys.length && keys.every(k => Number.isSafeInteger(data[k]) && Number(data[k]) >= 0), "Unexpected stats fields")
  check((await get(origin + "/api/admin/session")).status === 401, "Check anonymous admin access")
  const otp = await get(origin + "/api/otp/request", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ email: "verification@gmail.com", turnstileToken: "invalid-domain-probe" }),
  })
  check([403, 422].includes(otp.status), "Check external email rejection")
  update("VERIFIED_LIVE")
  return report("VERIFIED_LIVE", "npm run handover:guide", { loc })
})
