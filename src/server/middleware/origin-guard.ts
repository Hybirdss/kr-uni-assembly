import type { MiddlewareHandler } from "hono"
import { recordSecurityEvent } from "../lib/monitor"
import { fail, type WorkerEnv } from "./geoblock"

const limit = 4096

function safePayload(value: unknown, depth = 0): boolean {
  if (depth > 8) return false
  if (!value || typeof value !== "object") return depth > 0
  if (Array.isArray(value)) return depth > 0 && value.every(item => safePayload(item, depth + 1))
  for (const key of Object.keys(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") return false
    if (!safePayload((value as Record<string, unknown>)[key], depth + 1)) return false
  }
  return true
}

export const originGuardMiddleware: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  const { method } = c.req
  if (method === "GET" || method === "HEAD") return next()
  if (method !== "POST") {
    await recordSecurityEvent(c, "ORIGIN_BLOCKED", "warn", "method:" + method)
    return fail(c, "METHOD_NOT_ALLOWED", 405, { Allow: "GET, HEAD, POST" })
  }
  const { headers, body } = c.req.raw
  const site = headers.get("Sec-Fetch-Site")
  const mode = headers.get("Sec-Fetch-Mode")
  const origin = headers.get("Origin")
  if ((site !== null && site !== "same-origin") || (mode !== null && mode !== "cors" && mode !== "same-origin") ||
    !origin || origin.replace(/\/$/, "") !== c.env.APP_ORIGIN.replace(/\/$/, "")) {
    await recordSecurityEvent(c, "ORIGIN_BLOCKED", "warn", "origin")
    return fail(c, "FORBIDDEN_ORIGIN", 403)
  }
  if (headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    await recordSecurityEvent(c, "ORIGIN_BLOCKED", "warn", "content-type")
    return fail(c, "UNSUPPORTED_MEDIA_TYPE", 415)
  }
  const length = headers.get("Content-Length")
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) {
    void body?.cancel().catch(() => {})
    await recordSecurityEvent(c, "ORIGIN_BLOCKED", "warn", "payload-too-large")
    return fail(c, "PAYLOAD_TOO_LARGE", 413)
  }
  const reader = body?.getReader()
  const buffer = new Uint8Array(limit)
  let offset = 0
  try {
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      if (offset + value.byteLength > limit) {
        void reader.cancel().catch(() => {})
        await recordSecurityEvent(c, "ORIGIN_BLOCKED", "warn", "payload-too-large")
        return fail(c, "PAYLOAD_TOO_LARGE", 413)
      }
      buffer.set(value, offset)
      offset += value.byteLength
    }
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, offset)))
    if (!safePayload(parsed)) {
      await recordSecurityEvent(c, "ORIGIN_BLOCKED", "warn", "unsafe-json")
      return fail(c, "INVALID_JSON", 400)
    }
    c.set("parsedBody", parsed)
  } catch {
    return fail(c, "INVALID_JSON", 400)
  } finally {
    reader?.releaseLock()
  }
  return next()
}
