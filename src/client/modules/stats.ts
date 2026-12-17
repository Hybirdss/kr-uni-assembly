import { api, el } from "./api"

const keys = ["total", "enrolled", "alumni"] as const
export type Stats = Record<typeof keys[number], number> & { updatedAt: number }
const kst = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hourCycle: "h23",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
})

let latest = 0
export function showStats(data: Stats) {
  if (!Number.isFinite(data.updatedAt) || data.updatedAt < latest) return
  if (!keys.every(key => Number.isSafeInteger(data[key]) && data[key] >= 0)) throw new Error()
  for (const key of keys) el("#" + key).textContent = data[key].toLocaleString("ko-KR")
  el("#updated").textContent = kst.format(data.updatedAt) + " KST 기준"
  latest = data.updatedAt
}

export async function refresh() {
  const button = el<HTMLButtonElement>("#refresh")
  if (button.disabled) return
  button.disabled = true
  try {
    const data = await api<Stats>("stats")
    showStats(data)
  } catch {
    el("#updated").textContent = "집계 갱신 실패"
  } finally {
    button.disabled = false
  }
}

export function initStats() {
  el("#refresh").addEventListener("click", refresh)
  void refresh()
  window.setInterval(() => { if (!document.hidden) void refresh() }, 60000)
}
