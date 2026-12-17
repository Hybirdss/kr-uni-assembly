import { api, ApiError, captcha, el, message, request } from "./modules/api"

type Session = {
  csrfToken: string
  stats: { total: number; enrolled: number; alumni: number }
  dailyEmailUsed: number
  dailyEmailCap: number
  adminEmailMasked: string | null
  webhookConfigured: boolean
  securitySummary: { total24h: number; critical24h: number; byType: Record<string, number> }
  recentSecurityEvents: { eventType: string; severity: string; path: string; detail: string | null; createdAt: number }[]
  recentAuditLogs: { action: string; rowCount: number | null; createdAt: number; reason: string | null }[]
}

const login = el<HTMLFormElement>("#login")
const dashboard = el("#dashboard")
const logout = el("#logout")
const notice = el("#notice")
const purgeOtp = el<HTMLInputElement>("#purge-otp")
const purgeSubmit = el<HTMLButtonElement>("#purge-submit")
const security = captcha(login, "admin_login")
const value = (id: string) => el<HTMLInputElement>("#" + id).value
const kst = (ts: number) => new Date(ts).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) + " KST"
let csrf = ""
let purgeChallengeId = ""
let busy = false

function resetPurgeChallenge() {
  purgeChallengeId = ""
  purgeOtp.value = ""
  purgeOtp.disabled = purgeSubmit.disabled = true
  el("#purge-otp-status").textContent = ""
}

function signedOut() {
  csrf = ""
  resetPurgeChallenge()
  dashboard.hidden = logout.hidden = true
  dashboard.querySelectorAll("form").forEach(form => form.reset())
  for (const id of ["logs", "counts", "emails", "sec-summary", "sec-chips", "sec-events"]) el("#" + id).replaceChildren()
  login.hidden = false
  void security.start()
}

async function session() {
  const data = await api<Session>("admin/session")
  if (!data.csrfToken) throw new Error()
  csrf = data.csrfToken
  security.stop()
  login.hidden = true
  dashboard.hidden = logout.hidden = false
  const { total, enrolled, alumni } = data.stats
  el("#counts").textContent = `전체 서명 ${total}명 · 재학생 ${enrolled}명 · 졸업생 ${alumni}명`
  el("#emails").textContent = `오늘 메일 발송 ${data.dailyEmailUsed}건 · 일 한도 ${data.dailyEmailCap}건`
  el("#webhook-status").textContent = data.webhookConfigured ? "실시간 웹훅 활성" : "웹훅 미설정 (대시보드·Cloudflare 로그 관제)"
  el("#sec-summary").textContent = `최근 24시간 보안 이벤트 ${data.securitySummary.total24h}건 · 중요 경보 ${data.securitySummary.critical24h}건`
  el("#sec-chips").replaceChildren(...Object.entries(data.securitySummary.byType).map(([type, count]) => {
    const chip = document.createElement("span")
    chip.className = "chip"
    chip.textContent = `${type} ${count}건`
    return chip
  }))
  el("#sec-events").replaceChildren(...(data.recentSecurityEvents.length ? data.recentSecurityEvents.map(ev => {
    const item = document.createElement("li")
    if (ev.severity === "critical") item.className = "sev-critical"
    item.textContent = [kst(ev.createdAt), `[${ev.severity.toUpperCase()}]`, ev.eventType, ev.path, ev.detail].filter(Boolean).join(" · ")
    return item
  }) : [Object.assign(document.createElement("li"), { textContent: "최근 기록된 보안 이상 이벤트가 없습니다." })]))
  el("#purge-email-info").textContent = data.adminEmailMasked
    ? `파기 승인 메일 수신 계정: ${data.adminEmailMasked} (본인 학교 이메일 승인 필수)`
    : "운영자 학교 이메일(ADMIN_EMAIL)이 미설정되어 파기가 잠겨 있습니다."
  el<HTMLButtonElement>("#request-purge-otp").disabled = !data.adminEmailMasked
  el("#logs").replaceChildren(...data.recentAuditLogs.map(entry => {
    const item = document.createElement("li")
    item.textContent = [kst(entry.createdAt), entry.action, entry.rowCount === null ? "" : entry.rowCount + "건", entry.reason].filter(Boolean).join(" · ")
    return item
  }))
}

async function run(task: () => Promise<void>, initial = false) {
  if (busy) return
  busy = dashboard.inert = login.inert = logout.inert = true
  notice.textContent = "확인 중…"
  notice.classList.remove("success")
  try {
    await task()
    if (notice.textContent === "확인 중…") notice.textContent = ""
  } catch (error) {
    const expired = error instanceof ApiError && error.status === 401
    if (initial || expired) signedOut()
    else if (!login.hidden) security.reset()
    notice.textContent = initial && expired ? "" : message(error)
    if (notice.textContent) notice.focus()
  } finally {
    busy = dashboard.inert = login.inert = logout.inert = false
  }
}

login.addEventListener("submit", event => {
  event.preventDefault()
  if (!security.token()) return
  void run(async () => {
    const password = value("password")
    login.reset()
    await api("admin/login", { password, turnstileToken: security.token() })
    await session()
  })
})
logout.addEventListener("click", () => run(async () => { await api("admin/logout", {}, csrf); signedOut() }))
el("#reload").addEventListener("click", () => run(session))
el("#export").addEventListener("submit", event => {
  event.preventDefault()
  void run(async () => {
    const response = await request("admin/export", { reason: value("reason").trim() }, csrf)
    if (!response.headers.get("content-type")?.startsWith("text/csv")) throw new Error()
    const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(await response.blob()), download: "signatures.csv" })
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    el<HTMLFormElement>("#export").reset()
    await session()
  })
})
el("#request-purge-otp").addEventListener("click", () => {
  if (!window.confirm("정말 파기 승인번호를 본인 학교 이메일로 발송할까요?")) return
  void run(async () => {
    const result = await api<{ challengeId: string; maskedEmail: string }>("admin/purge/request", {}, csrf)
    purgeChallengeId = result.challengeId
    purgeOtp.disabled = purgeSubmit.disabled = false
    el("#purge-otp-status").textContent = `${result.maskedEmail}로 6자리 파기 승인번호를 발송했습니다. (유효 5분)`
    purgeOtp.focus()
    await session()
  })
})
el("#purge").addEventListener("submit", event => {
  event.preventDefault()
  if (!purgeChallengeId || !el<HTMLInputElement>("#approve").checked) return
  if (!window.confirm("정말 파기하시겠습니까? 본인 학교 이메일 승인 후 모든 서명과 인증 기록이 영구 삭제되며 되돌릴 수 없습니다.")) return
  void run(async () => {
    const password = value("again")
    const otp = purgeOtp.value.trim()
    el<HTMLInputElement>("#again").value = ""
    const result = await api<{ purgedSignatures: number }>("admin/purge", {
      reason: value("purpose").trim(), password, confirmPhrase: value("phrase"),
      approved: true, challengeId: purgeChallengeId, otp,
    }, csrf)
    signedOut()
    notice.classList.add("success")
    notice.textContent = `${result.purgedSignatures}건 파기 완료. 운영 안내에 따라 npm run handover:purge-infra 단계까지 마쳐 주세요.`
    notice.focus()
  })
})
void run(session, true)
