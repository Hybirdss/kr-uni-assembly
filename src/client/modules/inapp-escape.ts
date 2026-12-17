import { el } from "./api"

export function initBanner() {
  const ua = navigator.userAgent
  if (!/KAKAOTALK|everytime/i.test(ua)) return
  const banner = el("#inapp-banner")
  banner.hidden = false
  const url = location.origin + location.pathname
  const copy = el("#copy")
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url)
      copy.textContent = "복사 완료"
    } catch {
      window.prompt("링크를 복사해 브라우저에서 열어 주세요.", url)
    }
  }
  copy.addEventListener("click", copyLink)
  el("#dismiss").addEventListener("click", () => { banner.hidden = true })
  const external = el("#external")
  if (/KAKAOTALK/i.test(ua)) {
    external.addEventListener("click", () => location.assign("kakaotalk://web/openExternal?url=" + encodeURIComponent(url)))
  } else if (/Android/i.test(ua)) {
    external.addEventListener("click", () => location.assign("intent://" + location.host + location.pathname +
      "#Intent;scheme=https;package=com.android.chrome;end"))
  } else {
    external.hidden = true
    el("span", banner).textContent = "링크를 복사한 뒤 Safari에서 열어 주세요."
  }
}
