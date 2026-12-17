import { allowedEmailDomains, siteConfig } from "../generated/preset"
import { el } from "./modules/api"
import { initBanner } from "./modules/inapp-escape"
import { initModals } from "./modules/modals"
import { initFlows } from "./modules/sign-flow"
import { initStats } from "./modules/stats"

el("#agenda").textContent = siteConfig.agendaTitle
el("#summary").textContent = siteConfig.agendaSummary
el("#submission-recipient").textContent = siteConfig.thirdPartyRecipient
const list = el("#agenda-list")
siteConfig.agendaItems.forEach((item, index) => {
  const row = document.createElement("li")
  const number = document.createElement("span")
  number.textContent = `제${index + 1}호`
  row.appendChild(number)
  row.appendChild(document.createTextNode(item))
  list.appendChild(row)
})
el(".agenda-box").hidden = !list.childElementCount
const domain = allowedEmailDomains[0]
el(".live").textContent = allowedEmailDomains.length === 1 && domain && domain.length <= 14
  ? "@" + domain + " 인증" : "학교 메일 인증"

initBanner()
initModals()
initStats()
initFlows()
