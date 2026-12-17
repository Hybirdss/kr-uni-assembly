import { allowedEmailDomains, preset } from "../../generated/preset"
import { validateAndCanonicalizeEmail, validateAndCanonicalizeStudentId, validateDepartment, validatePersonName } from "../../shared/identity"
import { CONSENT_VERSION, type Sign, type WithdrawConfirm } from "../../shared/schema"
import { api, captcha, el, message } from "./api"
import { showStats, type Stats } from "./stats"

type Challenge = { challengeId: string; expiresInSec: number; resendCooldownSec: number }
type Resume = { challengeId: string; localPart: string; domain: string; expiresAt: number; resendAt: number }
const key = "assembly:" + preset.presetId + ":sign"
const allowed = new Set(allowedEmailDomains)
const utf8 = new TextEncoder()
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const unb64 = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0))
const resumeKey = (bytes: Uint8Array<ArrayBuffer>) => crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"])
const resumeAad = (challengeId: string, domain: string) => utf8.encode("resume:" + challengeId + ":" + domain)
const pad2 = (value: number) => String(value).padStart(2, "0")

function forget() {
  try { localStorage.removeItem(key); sessionStorage.removeItem(key) } catch { return }
}

async function save(item: Resume) {
  try {
    const raw = crypto.getRandomValues(new Uint8Array(32))
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ct = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: resumeAad(item.challengeId, item.domain) },
      await resumeKey(raw), utf8.encode(item.localPart),
    )
    sessionStorage.setItem(key, b64(raw))
    localStorage.setItem(key, JSON.stringify({ ...item, localPart: b64(new Uint8Array([...iv, ...new Uint8Array(ct)])) }))
  } catch { forget() }
}

async function restore(): Promise<Resume | undefined> {
  try {
    const item = JSON.parse(localStorage.getItem(key) ?? "null") as Resume | null
    if (!item) return
    const { challengeId, domain, expiresAt, resendAt } = item
    const ttl = expiresAt - Date.now()
    if (typeof challengeId === "string" && challengeId && challengeId.length <= 128 &&
      typeof item.localPart === "string" && item.localPart.length <= 160 && allowed.has(domain) &&
      Number.isSafeInteger(expiresAt) && ttl > 0 && ttl <= 300000 &&
      Number.isSafeInteger(resendAt) && resendAt <= expiresAt) {
      const secret = sessionStorage.getItem(key)
      if (!secret) return
      const bytes = unb64(item.localPart)
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: resumeAad(challengeId, domain) },
        await resumeKey(unb64(secret)), bytes.slice(12),
      )
      const localPart = new TextDecoder().decode(plain)
      validateAndCanonicalizeEmail(localPart + "@" + domain, preset, allowed)
      return { challengeId, localPart, domain, expiresAt, resendAt }
    }
  } catch { forget(); return }
  forget()
}

function domainControl(box: HTMLElement) {
  box.dataset.longDomain = String(allowedEmailDomains.some(domain => domain.length > 18))
  if (allowedEmailDomains.length > 1) {
    const select = document.createElement("select")
    select.setAttribute("aria-label", "학교 이메일 도메인")
    for (const domain of allowed) select.add(new Option("@" + domain, domain))
    return box.appendChild(select)
  }
  const badge = document.createElement("span")
  badge.className = "domain"
  badge.textContent = "@" + allowedEmailDomains[0]
  box.appendChild(badge)
}

function signature(form: HTMLFormElement, proof: WithdrawConfirm): Sign | undefined {
  const input = (name: string) => el<HTMLInputElement>(`[name="${name}"]`, form)
  for (const [name, validate, hint] of [
    ["name", validatePersonName, "이름을 확인해 주세요."],
    ["studentId", validateAndCanonicalizeStudentId, preset.studentIdRule.hintKo],
    ["department", validateDepartment, "학과(부)를 확인해 주세요."],
  ] as const) {
    const field = input(name)
    try { validate(field.value, preset) } catch {
      field.setCustomValidity(hint)
      field.reportValidity()
      field.addEventListener("input", () => field.setCustomValidity(""), { once: true })
      return
    }
  }
  const status = new FormData(form).get("status")
  if ((status !== "enrolled" && status !== "alumni") || !input("consentCollect").checked || !input("consentThirdParty").checked) return
  return {
    ...proof, status, name: input("name").value, studentId: input("studentId").value, department: input("department").value,
    consentCollect: true, consentThirdParty: true, consentVersion: CONSENT_VERSION,
  }
}

async function flow(root: HTMLElement, signing: boolean) {
  const first = el<HTMLFormElement>(".request", root)
  const second = el<HTMLFormElement>(".confirm", root)
  const local = el<HTMLInputElement>(".email input", first)
  const domain = domainControl(el(".email", first))
  const otp = el<HTMLInputElement>("[name=otp]", second)
  const feedback = el(".feedback", root)
  const resend = el<HTMLButtonElement>(".resend", second)
  const security = captcha(first, signing ? "otp_request" : "withdraw_otp")
  let state: Resume | undefined
  let interval = 0
  let busy = false
  let revision = 0

  function step(current: 1 | 2 | "done") {
    if (!signing) return
    const steps = el(".steps", root)
    steps.hidden = current === "done"
    steps.querySelectorAll("li").forEach((item, index) => {
      if (index + 1 === current) item.setAttribute("aria-current", "step")
      else item.removeAttribute("aria-current")
    })
  }

  function clear() {
    window.clearInterval(interval)
    if (signing && state) forget()
    state = undefined
    otp.value = ""
  }

  function begin() {
    clear()
    second.reset()
    second.querySelectorAll("input").forEach(input => input.setCustomValidity(""))
    feedback.textContent = ""
    feedback.classList.remove("success")
    first.hidden = false
    second.hidden = true
    step(1)
    void security.start()
  }

  function tick() {
    if (!state || busy) return
    const now = Date.now()
    const left = Math.ceil((state.expiresAt - now) / 1000)
    if (left <= 0) {
      begin()
      feedback.textContent = "인증 시간이 지났습니다. 새 번호를 요청해 주세요."
      return
    }
    const wait = Math.ceil((state.resendAt - now) / 1000)
    resend.disabled = wait > 0
    resend.textContent = wait > 0 ? `재발송 ${pad2(Math.floor(wait / 60))}:${pad2(wait % 60)}` : "재발송"
    el(".timer", second).textContent = `남은 시간 ${Math.floor(left / 60)}:${pad2(left % 60)}`
  }

  function verify(item: Resume) {
    security.stop()
    state = item
    local.value = item.localPart
    if (domain) domain.value = item.domain
    first.hidden = true
    second.hidden = false
    step(2)
    el(".address", second).textContent = item.localPart + "@" + item.domain
    feedback.textContent = ""
    tick()
    interval = window.setInterval(tick, 1000)
    root.scrollTop = 0
    otp.focus()
  }

  const lock = (value: boolean) => { busy = first.inert = second.inert = value }

  first.addEventListener("submit", async event => {
    event.preventDefault()
    if (busy || !security.token()) return
    let email: string
    try {
      email = validateAndCanonicalizeEmail(local.value + "@" + (domain?.value ?? allowedEmailDomains[0]), preset, allowed).email
    } catch {
      feedback.textContent = "학교 이메일의 @ 앞부분만 입력해 주세요."
      local.focus()
      return
    }
    const current = revision
    lock(true)
    feedback.textContent = "인증번호 발송 중…"
    try {
      const data = await api<Challenge>(signing ? "otp/request" : "withdraw/request", { email, turnstileToken: security.token() })
      if (current !== revision) return
      if (!data.challengeId || !Number.isFinite(data.expiresInSec) || !Number.isFinite(data.resendCooldownSec)) throw new Error()
      const now = Date.now()
      const at = email.indexOf("@")
      const item = {
        challengeId: data.challengeId, localPart: email.slice(0, at), domain: email.slice(at + 1),
        expiresAt: now + Math.min(300, data.expiresInSec) * 1000, resendAt: now + data.resendCooldownSec * 1000,
      }
      if (signing) await save(item)
      lock(false)
      verify(item)
    } catch (error) {
      if (current !== revision) return
      lock(false)
      feedback.textContent = message(error)
      security.reset()
    }
  })

  second.addEventListener("submit", async event => {
    event.preventDefault()
    tick()
    if (!state || busy) return
    const proof = { email: state.localPart + "@" + state.domain, challengeId: state.challengeId, otp: otp.value }
    const payload = signing ? signature(second, proof) : proof
    if (!payload) return
    const current = revision
    lock(true)
    feedback.textContent = "처리 중…"
    try {
      const data = await api<{ stats: Stats }>(signing ? "sign" : "withdraw/confirm", payload)
      showStats(data.stats)
      if (current !== revision) return
      clear()
      first.reset()
      second.reset()
      second.hidden = true
      step("done")
      feedback.classList.add("success")
      feedback.textContent = signing ? "서명이 완료되었습니다. 참여해 주셔서 감사합니다." : "서명을 철회하고 운영 명부에서 삭제했습니다."
      feedback.focus()
    } catch (error) {
      if (current === revision) {
        feedback.textContent = message(error)
        feedback.focus()
      }
    } finally {
      if (current === revision) lock(false)
    }
  })

  el(".back", second).addEventListener("click", () => { begin(); local.focus() })
  resend.addEventListener("click", () => {
    begin()
    feedback.textContent = "보안 확인 후 인증번호를 다시 요청해 주세요."
    local.focus()
  })
  if (signing) {
    const saved = await restore()
    if (saved) verify(saved)
    else begin()
    window.addEventListener("pageshow", tick)
  } else {
    root.addEventListener("activate", begin)
    root.addEventListener("close", () => {
      revision++; lock(false); clear(); security.stop(); first.reset(); second.reset()
    })
  }
}

export function initFlows() {
  const student = el<HTMLInputElement>("#student")
  const rule = preset.studentIdRule
  student.placeholder = rule.placeholder
  student.inputMode = rule.allowLetters || rule.allowHyphenInput ? "text" : "numeric"
  el("#hint").textContent = rule.hintKo
  void flow(el("#sign"), true)
  void flow(el("#withdraw-modal"), false)
}
