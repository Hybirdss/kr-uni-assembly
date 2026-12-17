import type { MiddlewareHandler } from "hono"
import type { WorkerEnv } from "./geoblock"

const headers = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; worker-src 'none'; manifest-src 'none'; media-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; upgrade-insecure-requests",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "accelerometer=(), autoplay=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=(), interest-cohort=()",
  Vary: "CF-IPCountry",
}

export const securityHeadersMiddleware: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  await next()
  c.res = new Response(c.res.body, c.res)
  const { headers: out, status } = c.res
  const { path, method } = c.req
  for (const [key, value] of Object.entries(headers)) out.set(key, value)
  for (const drop of ["Access-Control-Allow-Origin", "CDN-Cache-Control", "Cloudflare-CDN-Cache-Control", "Pragma", "Server", "X-Powered-By"]) {
    out.delete(drop)
  }
  if (path.startsWith("/api/") || /^\/admin(?:\.html)?$/.test(path)) out.set("X-Robots-Tag", "noindex, nofollow")
  const html = /^(text\/html|application\/xhtml\+xml)/i.test(out.get("Content-Type") ?? "")
  if (status === 200 && !html && method === "GET" && path === "/api/stats") {
    out.set("Cache-Control", "public, max-age=10, s-maxage=15, stale-while-revalidate=30")
  } else if (status === 200 && !html && /^\/(assets|brand)\//.test(path)) {
    out.set("Cache-Control", "public, max-age=31536000, immutable")
    if (/\.svg$/i.test(path)) out.set("Content-Security-Policy", "default-src 'none'; sandbox")
  } else if (status === 200 && !html && method === "GET" && /^\/(?:robots\.txt|sitemap\.xml)$/.test(path)) {
    out.set("Cache-Control", "public, max-age=3600")
  } else {
    out.set("Cache-Control", "no-store, max-age=0")
    out.set("CDN-Cache-Control", "no-store")
    out.set("Pragma", "no-cache")
  }
}
