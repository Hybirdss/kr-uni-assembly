import { setTimeout as sleep } from "node:timers/promises"
import { check, Failure, state } from "./state"

export class ApiError extends Failure {
  constructor(readonly status: number) { super("Cloudflare HTTP " + status + " (payload redacted)") }
}

interface Envelope<T> {
  result: T
  success: boolean
  result_info?: { total_pages?: number, total_count?: number }
}
async function request<T>(path: string, method: string, body?: unknown, beforeRetry?: () => Promise<void>): Promise<Envelope<T>> {
  const token = process.env.CLOUDFLARE_API_TOKEN
  check(token && path.startsWith("/"), "Check CLOUDFLARE_API_TOKEN")
  for (let attempt = 0; ; attempt++) {
    const response = await fetch("https://api.cloudflare.com/client/v4" + path, {
      method, redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch(() => { throw new Failure("Cloudflare request failed or timed out") })
    if (attempt < 3 && (response.status === 429 || response.status >= 500)) {
      await response.body?.cancel()
      const retry = response.headers.get("Retry-After")
      const delay = retry === null ? NaN : /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()
      await sleep(Number.isFinite(delay) ? Math.max(0, delay) : 500 * 2 ** attempt)
      await beforeRetry?.()
      continue
    }
    if (!response.ok) throw new ApiError(response.status)
    if (response.status === 204) return { success: true, result: undefined as T }
    const data = await response.json<Envelope<T>>().catch(() => { throw new ApiError(response.status) })
    if (!data?.success) throw new ApiError(response.status)
    return data
  }
}
export async function api<T>(path: string, method = "GET", body?: unknown, beforeRetry?: () => Promise<void>) {
  return (await request<T>(path, method, body, beforeRetry)).result
}
export async function list<T>(path: string) {
  const items: T[] = []
  for (let page = 1; ; page++) {
    const { result, result_info: info } = await request<T[]>(path + (page === 1 ? "" : "?page=" + page), "GET")
    items.push(...result)
    if (!result.length || (info?.total_pages !== undefined ? page >= info.total_pages : items.length >= (info?.total_count ?? 0))) return items
  }
}
export function account() {
  const id = process.env.CLOUDFLARE_ACCOUNT_ID
  const previous = state().accountId
  check(id && /^[\w-]+$/.test(id) && (!previous || previous === id), "Check CLOUDFLARE_ACCOUNT_ID and deployment state")
  return "/accounts/" + id
}
export async function verifyAccount(domain: string) {
  const base = account()
  const token = await api<{ status: string }>("/user/tokens/verify").catch(error => {
    if (error instanceof ApiError && [400, 401, 403].includes(error.status)) return api<{ status: string }>(base + "/tokens/verify")
    throw error
  })
  check(token.status === "active", "Inactive Cloudflare token")
  let id = process.env.CLOUDFLARE_ZONE_ID
  if (!id) {
    const zones = await list<{ id: string, name: string, account: { id: string } }>("/zones")
    id = zones.filter(z => base === "/accounts/" + z.account.id && (domain === z.name || domain.endsWith("." + z.name)))
      .sort((a, b) => b.name.length - a.name.length)[0]?.id
  }
  check(id && /^[\w-]+$/.test(id), "Set CLOUDFLARE_ZONE_ID")
  const zone = await api<{ name: string, account: { id: string } }>("/zones/" + id)
  check(base === "/accounts/" + zone.account.id && (domain === zone.name || domain.endsWith("." + zone.name)), "Zone or account mismatch")
  return id
}
