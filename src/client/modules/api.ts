export function el<T extends HTMLElement = HTMLElement>(selector: string, root: Document | HTMLElement = document): T {
  const node = root.querySelector<T>(selector)
  if (!node) throw new Error(selector)
  return node
}

const errors: Record<string, string> = {
  OTP_INVALID: "인증번호를 다시 확인해 주세요.",
  OTP_EXPIRED: "인증번호가 만료되었습니다. 다시 요청해 주세요.",
  OTP_LOCKED: "입력 횟수를 초과했습니다. 인증번호를 다시 요청해 주세요.",
  SIGNATURES_CLOSED: "서명 접수가 마감되었습니다.",
  OTP_ALREADY_USED: "이미 사용한 번호입니다. 새 번호를 요청해 주세요.",
  SIGNATURE_NOT_FOUND: "해당 이메일로 등록된 서명이 없습니다.",
  MAIL_UNAVAILABLE: "메일 발송에 실패했습니다. 잠시 후 다시 시도해 주세요.",
  ADMIN_EMAIL_UNCONFIGURED: "운영자 학교 이메일(ADMIN_EMAIL)이 설정되지 않았습니다. cf:secrets로 먼저 등록해 주세요.",
  TURNSTILE_INVALID: "보안 확인을 다시 진행해 주세요.",
  INVALID_STUDENT_ID: "학번 형식을 확인해 주세요.",
  INVALID_EMAIL: "이메일 아이디를 확인해 주세요.",
  INVALID_NAME: "이름을 확인해 주세요.",
  INVALID_DEPARTMENT: "학과(부)를 확인해 주세요.",
}
const statusErrors: Record<number, string> = {
  401: "인증 정보를 확인하고 다시 시도해 주세요.",
  409: "이미 처리된 서명인지 확인해 주세요.",
  422: "입력 내용과 인증번호를 확인해 주세요.",
  429: "요청이 많습니다. 잠시 후 다시 시도해 주세요.",
}

export class ApiError extends Error {
  constructor(readonly status: number, code: string) {
    super(Object.hasOwn(errors, code) ? errors[code]
      : statusErrors[status] ?? "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.")
  }
}

export const message = (error: unknown) =>
  error instanceof ApiError ? error.message : "연결을 확인한 뒤 다시 시도해 주세요."

export async function request(path: string, body?: object, csrf?: string) {
  const response = await fetch("/api/" + path, {
    credentials: "same-origin", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(20000),
    ...(body && { method: "POST", headers: { "Content-Type": "application/json", ...(csrf && { "X-CSRF-Token": csrf }) }, body: JSON.stringify(body) }),
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null) as { error?: string } | null
    throw new ApiError(response.status, data?.error ?? "")
  }
  return response
}

export async function api<T = unknown>(path: string, body?: object, csrf?: string): Promise<T> {
  const response = await request(path, body, csrf)
  const result = response.status === 204 ? {} : await response.json() as { ok?: boolean; error?: string }
  if (!result || result.ok === false) throw new ApiError(response.status, result?.error ?? "")
  return result as T
}

type Turnstile = { render(container: HTMLElement, options: Record<string, unknown>): string; remove(id: string): void; reset(id: string): void }
const buildSiteKey = (import.meta as ImportMeta & { env: { VITE_TURNSTILE_SITE_KEY?: string } }).env.VITE_TURNSTILE_SITE_KEY ?? ""
let configPromise: Promise<string> | undefined
const loadSiteKey = () => buildSiteKey ? Promise.resolve(buildSiteKey)
  : (configPromise ??= api<{ turnstileSiteKey?: string }>("config").then(d => d.turnstileSiteKey ?? "").catch(() => ""))

export function captcha(form: HTMLFormElement, action: string) {
  const box = el(".captcha", form)
  const submit = el<HTMLButtonElement>(".primary", form)
  const service = () => (window as Window & { turnstile?: Turnstile }).turnstile
  let widget: string | undefined
  let token = ""
  let compact = window.innerWidth < 360
  let generation = 0
  let expiry = 0

  function set(value: string) {
    window.clearTimeout(expiry)
    token = value
    submit.disabled = !token
    if (value) expiry = window.setTimeout(reset, 165000)
  }
  function stop() {
    generation++
    set("")
    if (widget !== undefined) service()?.remove(widget)
    widget = undefined
    box.classList.remove("mounted")
    box.replaceChildren()
  }
  function reset() {
    set("")
    if (widget !== undefined) service()?.reset(widget)
  }
  function notice(text: string, retry = false) {
    const label = document.createElement(retry ? "button" : "span")
    const icon = document.createElement("span")
    icon.className = "ic " + (retry ? "ic-refresh" : "ic-shield")
    icon.setAttribute("aria-hidden", "true")
    label.appendChild(icon)
    label.appendChild(document.createTextNode(text))
    if (label instanceof HTMLButtonElement) {
      label.type = "button"
      label.addEventListener("click", () => { configPromise = undefined; service() ? void start() : location.reload() })
    }
    box.replaceChildren(label)
  }
  async function start() {
    stop()
    const current = generation
    notice("보안 확인 준비 중…")
    try {
      const siteKey = await loadSiteKey()
      if (current !== generation) return
      if (!siteKey) return notice("보안 확인 다시 시도", true)
      if (!service() && document.readyState !== "complete") {
        await new Promise(resolve => window.addEventListener("load", resolve, { once: true }))
      }
      if (current !== generation) return
      const client = service()
      if (!client) throw new Error()
      box.replaceChildren()
      box.classList.add("mounted")
      compact = window.innerWidth < 360
      widget = client.render(box, {
        sitekey: siteKey, action, language: "ko", size: compact ? "compact" : "flexible",
        callback: (value: string) => { if (generation === current) set(value) },
        "expired-callback": () => { if (generation === current) set("") },
        "error-callback": () => { if (generation === current) set("") },
      })
    } catch {
      if (current === generation) notice("보안 확인 다시 시도", true)
    }
  }
  window.addEventListener("resize", () => {
    if (widget !== undefined && compact !== (window.innerWidth < 360)) void start()
  })
  return { start, stop, reset, token: () => token }
}
