import { siteConfig as ACTIVE_SITE } from "../../generated/preset"
import { CONSENT_VERSION } from "../../shared/schema"
import { el } from "./api"

const site = ACTIVE_SITE
const contact = site.handoffContact || site.mailFrom
const retention = `철회 또는 제출 확인 시까지 보관하며, 서명일부터 최대 ${site.retentionMaxDays}일 이내에 파기합니다.`
const recipientTerm = `수령자는 소집 요건 확인이 끝나는 즉시, 늦어도 서명일부터 ${site.retentionMaxDays}일 이내에 파기합니다.`
const recovery = site.d1Plan === "free" ? 7 : 30

function transfers(article: HTMLElement) {
  const mail = {
    resend: ["Resend · privacy@resend.com", "미국", "일반 요금제에서 발송 내역과 본문 30일"],
    brevo: ["Brevo · https://help.brevo.com", "프랑스·독일", "로그·미리보기는 계정 설정에 따르며 기본 설정에서는 기한 없이 보관될 수 있습니다."],
    ses: ["Amazon Web Services · https://aws.amazon.com/contact-us/", site.awsRegion === "ap-northeast-2" ? "대한민국 서울" : site.awsRegion, "발송 처리 및 계정에 설정된 이벤트 기록 보관 기간"],
  }[site.emailProvider]
  const table = document.createElement("table")
  table.createCaption().textContent = "메일 발송 및 국외이전 내역"
  for (const [label, description] of [
    ["처리자·연락처", mail[0]], ["처리 국가·지역", mail[1]],
    ["항목", "학교 이메일, 인증번호가 담긴 메일, 발송 기록"],
    ["시기·방법", "인증 요청 시 암호화된 통신으로 전송"],
    ["목적", "서명·철회 인증번호 발송 및 전송 오류 처리"], ["보유 기간", mail[2]],
  ] as const) {
    const row = table.insertRow()
    const heading = document.createElement("th")
    heading.scope = "row"
    heading.textContent = label
    row.appendChild(heading)
    row.insertCell().textContent = description ?? ""
  }
  article.appendChild(table)
}

function policy() {
  const article = el("#policy")
  const add = (tag: "p" | "h3", text: string, id?: string) => {
    const node = document.createElement(tag)
    node.textContent = text
    if (id) node.id = id
    article.appendChild(node)
  }
  const section = (title: string, body: string, id?: string) => { add("h3", title, id); add("p", body) }
  add("p", `${site.organizerName} (대표 ${site.representative})은 개인정보 보호법 제30조에 따라 다음과 같이 공개합니다. 적용 버전 ${CONSENT_VERSION}`)
  section("1. 수집·이용 목적과 항목", "개인정보 보호법 제15조에 따라 동의를 받아 학교 이메일로 본인 확인과 철회를 처리하고, 이름·학번·학과(부)·학적 구분·서명 시각으로 중복을 확인하고 소집 요구 명부를 작성합니다. 동의 시각과 버전을 기록합니다. 수집·이용을 거부할 수 있으나 거부하면 서명할 수 없습니다.", "collect")
  section("2. 처리 및 보유 기간", retention + " 인증번호는 발급 후 5분간 유효합니다. 만료된 인증 기록은 정기 정리 시 삭제합니다.")
  section("3. 제3자 제공", `제17조에 따른 별도 동의를 받아 ${site.thirdPartyRecipient}에 학생총회 소집 요건 확인용으로 이름, 학번, 학과(부), 학적 구분, 이메일 도메인 및 서명 시각을 제공합니다. ${recipientTerm} 제공을 거부할 수 있으나 거부하면 명부에 서명할 수 없습니다.`, "third")
  section("4. 처리 위탁과 국외이전", "Cloudflare, Inc. (cloudflare.com/privacypolicy)는 접속 시 IP와 브라우저 정보를 이용해 자동 요청을 차단하고, 서명 시 암호화한 명부와 인증 기록을 처리합니다. 글로벌 네트워크와 아시아·태평양 지역 데이터베이스에서 국외 처리가 발생할 수 있습니다.")
  transfers(article)
  add("p", `서비스 제공에 필요한 처리 위탁·보관은 제28조의8 제1항 제3호의 요건을 충족하는 범위에서 진행합니다. 이전을 원하지 않으면 인증 요청을 중단하거나 ${contact}로 처리 정지를 요청하세요. 이 경우 온라인 인증과 서명이 제한됩니다.`)
  section("5. 파기 절차와 방법", `서명 명부는 자동으로 파기되지 않으며, 철회 또는 제출·보관 종료 후 운영 대표자(총대)의 최종 승인을 거쳐 담당자가 수동으로 운영 데이터와 내보낸 파일을 삭제하고 출력물은 분쇄합니다. Cloudflare D1 Time Travel 복구 이력은 삭제 후 최대 ${recovery}일간 남을 수 있습니다. 운영 종료 시 승인을 거쳐 암호화 키와 데이터베이스를 폐기합니다.`)
  section("6. 정보주체와 법정대리인의 권리", `본인 또는 대리인은 ${contact}로 열람, 정정, 삭제, 처리 정지 및 동의 철회를 요청할 수 있습니다. 본인이나 대리 권한을 확인한 뒤 처리합니다. 페이지의 ‘서명 철회’에서 직접 삭제할 수 있으며, 이미 제출된 명부는 수령자에게도 삭제를 요청해 주세요.`)
  section("7. 안전성 확보 조치", "통신을 암호화하고 이름·학번·학과(부)는 암호화해 저장합니다. 이메일 중복 확인에는 키 기반 해시를 사용합니다. 관리자 접근을 제한하고 명부 내보내기와 파기 이력을 기록합니다.")
  section("8. 자동 수집과 브라우저 저장", "부정 이용 방지와 접속 지역 확인에 IP 주소와 기기 정보가 처리됩니다. 관리자 로그인은 세션 쿠키를 사용합니다. 인증 재개를 위해 브라우저에 요청 식별자, 암호화된 이메일 아이디와 도메인, 만료·재전송 시각을 최대 5분간 유효하게 저장합니다. 복호화 키는 현재 탭의 세션에만 보관합니다. 창을 닫은 경우 다음 방문 시 만료된 값을 지웁니다. 브라우저에서 사이트 데이터를 삭제하거나 차단하면 인증 재개와 로그인이 제한될 수 있습니다.")
  section("9. 개인정보 보호책임자와 피해 구제", `보호책임자 ${site.privacyOfficer} · 문의 및 열람 청구 ${contact}. 개인정보침해 신고센터 또는 개인정보분쟁조정위원회를 통해 상담이나 분쟁 조정을 신청할 수 있습니다.`)
  section("10. 처리방침 변경", `변경 내용과 적용 시점은 ${site.customDomain}의 개인정보 처리방침에 공개하며, 동의가 필요한 사항이 바뀌면 다시 동의를 받습니다.`)
}

export function initModals() {
  el("[data-retention]").textContent = retention
  el("[data-recipient]").textContent = site.thirdPartyRecipient
  el("[data-recipient-term]").textContent = recipientTerm
  el("#contact").textContent = `${site.organizerName} · ${site.representative} · ${contact}`
  el("#organizer").textContent = `${site.organizerName} · 대표 ${site.representative}`
  if (site.repoUrl) {
    el<HTMLAnchorElement>("#source").href = site.repoUrl
    const guide = el<HTMLAnchorElement>("#guide")
    guide.href = site.repoUrl.replace(/\/$/, "") + "/blob/HEAD/HANDOFF.md"
    guide.hidden = false
  }
  policy()
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-open]")) {
    button.addEventListener("click", () => {
      const dialog = el<HTMLDialogElement>("#" + button.dataset.open)
      dialog.showModal()
      dialog.scrollTop = 0
      dialog.dispatchEvent(new Event("activate"))
      if (button.dataset.jump) el("#" + button.dataset.jump, dialog).scrollIntoView({ block: "start" })
    })
  }
  for (const dialog of document.querySelectorAll("dialog")) {
    el(".close", dialog).addEventListener("click", () => dialog.close())
  }
}
