import { randomUUID } from "node:crypto"
import { existsSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { createInterface } from "node:readline/promises"
import * as v from "valibot"
import { safeWebhookUrl } from "../src/server/lib/monitor"
import { resolveAllowedEmailDomains, validateAndCanonicalizeEmail } from "../src/shared/identity"
import { SiteConfigSchema, UniversityCatalogSchema, type SiteConfig } from "../src/shared/schema"
import { prompt as hiddenPrompt } from "./cf-secrets"
import { check, checkIgnore, cli, localSecrets, read, report, run } from "./lib/state"
import { searchPresets } from "./preset-search"

function writeSecretsFile(entries: Record<string, string>) {
  const lines = Object.entries(entries)
    .filter(([, val]) => val.length > 0)
    .map(([k, val]) => `${k}=${/[\s#"'`]/.test(val) ? JSON.stringify(val) : val}`)
  const temp = ".secrets.local." + randomUUID()
  try {
    writeFileSync(temp, lines.join("\n") + "\n", { mode: 0o600, flag: "wx" })
    renameSync(temp, ".secrets.local")
  } finally {
    if (existsSync(temp)) unlinkSync(temp)
  }
}

cli(import.meta.url, [], async () => {
  checkIgnore()
  check(process.stdin.isTTY && process.stderr.isTTY, "Run npm run setup in an interactive terminal")
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  const out = (msg: string) => process.stderr.write(msg + "\n")
  const ask = async (label: string, fallback = "") => {
    const suffix = fallback ? ` [${fallback}]` : ""
    const ans = (await rl.question(`${label}${suffix}: `)).trim()
    return ans || fallback
  }

  const catalog = v.parse(UniversityCatalogSchema, JSON.parse(read("data/universities.kr.json")))
  const forbiddenHosts = catalog.universities.flatMap(p => [p.homepageDomain, ...p.emailDomains, ...(p.excludedStaffDomains ?? [])])

  try {
    out("\n=== kr-uni-assembly 간편 설정 마법사 ===\n")

    let chosenId = ""
    while (!chosenId) {
      const q = await ask("1) 대학 이름 검색 (예: 고려대, 연세대, 부산대)")
      const hits = searchPresets(q, 5)
      if (!hits.length) { out("   일치하는 대학이 없습니다. 다시 입력해 주세요."); continue }
      hits.forEach((h, i) => out(`   ${i + 1}) ${h.nameKo} (${h.presetId}) · @${h.emailDomains.join(", @")}`))
      const pick = await ask("   번호 선택 (다시 검색하려면 0)", "1")
      if (pick === "0") continue
      const idx = Number.parseInt(pick, 10) - 1
      if (idx >= 0 && idx < hits.length) chosenId = hits[idx]!.presetId
      else out("   올바른 번호를 입력해 주세요.")
    }
    const uni = catalog.universities.find(p => p.presetId === chosenId)!
    const allowed = resolveAllowedEmailDomains(uni)
    out(`   -> 선택됨: ${uni.nameKo} (허용 도메인: @${[...allowed].join(", @")})\n`)

    out("2) 학생총회에 제출하고 싶은 현안(안건)을 입력하세요.")
    const agendaItems: string[] = []
    while (!agendaItems.length) {
      const first = await ask("   제1호 안건 (예: 학내 주요 현안에 대한 학생 사회 입장 결의에 관한 건)")
      if (first.length >= 2) agendaItems.push(first)
      else out("   제1호 안건은 필수입니다.")
    }
    for (let n = 2; n <= 5; n++) {
      const hint = n === 2 ? "결의 안건의 결과에 따른 후속 행동의 전반적인 사항을 중앙운영위원회로 위임하는 것에 관한 건" : ""
      const next = await ask(`   제${n}호 안건 (추가 없으면 빈칸 Enter${hint ? ", 기본 문구 쓰려면 '기본' 입력" : ""})`)
      if (!next) break
      agendaItems.push(next === "기본" && hint ? hint : next)
    }
    const agendaTitle = await ask("   페이지 제목", `${uni.nameKo} 학생총회 소집 요구`)
    const agendaSummary = await ask("   안건 요약 한 줄", `아래 안건 의결을 위해 ${uni.nameKo} 학생총회 소집을 요구합니다.`)

    out("\n3) 운영자(총대) · 공개 주소 · 메일 발송 설정")
    let representative = ""
    while (!representative) representative = await ask("   대표 소집 요구인(총대) 성명")
    const privacyOfficer = await ask("   개인정보 보호책임자 성명", representative)
    const organizerName = await ask("   주최 단체명", `${uni.nameKo} 학생총회 소집 요구 준비모임`)
    const thirdPartyRecipient = await ask("   서명부 제출 수령 기구", `${uni.nameKo} 총학생회 중앙운영위원회`)
    const handoffContact = await ask("   문의 연락처(이메일, 선택)", "")

    let customDomain = ""
    while (!customDomain) {
      const raw = (await ask("   공개 도메인 (예: assembly.mydomain.org)")).replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase()
      if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(raw)) customDomain = raw
      else out("   올바른 도메인 형식(예: assembly.mydomain.org)을 입력해 주세요.")
    }

    let emailProvider: SiteConfig["emailProvider"] = "resend"
    const provPick = await ask("   메일 발송 서비스 — 1) Resend [추천]  2) Brevo  3) AWS SES", "1")
    if (provPick === "2" || provPick.toLowerCase() === "brevo") emailProvider = "brevo"
    else if (provPick === "3" || provPick.toLowerCase() === "ses") emailProvider = "ses"
    const awsRegion = emailProvider === "ses" ? await ask("   AWS SES 리전", "ap-northeast-2") : "ap-northeast-2"

    let mailFrom = ""
    while (!mailFrom) {
      const raw = (await ask("   발신 이메일 주소 (본인 소유 도메인, 대학 .ac.kr/.edu 불가)")).toLowerCase()
      const host = raw.split("@")[1] ?? ""
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) { out("   올바른 이메일 형식이 아닙니다."); continue }
      if (/\.(edu|ac\.kr)$/.test(host) || forbiddenHosts.some(d => host === d || host.endsWith("." + d))) {
        out("   대학 도메인(.ac.kr/.edu)은 발신 주소로 사칭할 수 없습니다. 본인 소유 도메인 주소를 입력해 주세요.")
        continue
      }
      mailFrom = raw
    }

    const site: SiteConfig = v.parse(SiteConfigSchema, {
      presetId: uni.presetId,
      agendaTitle,
      agendaSummary,
      agendaItems,
      organizerName,
      representative,
      privacyOfficer,
      thirdPartyRecipient,
      emailProvider,
      awsRegion,
      mailFrom,
      customDomain,
      d1Plan: "free",
      retentionMaxDays: 180,
      extraEmailDomains: [],
      disabledEmailDomains: [],
      handoffContact,
      repoUrl: "",
    })
    writeFileSync("site.config.json", JSON.stringify(site, null, 2) + "\n")
    out("\n-> site.config.json 저장 완료. 프리셋을 적용합니다...")
    run("npm", "run", "preset:apply", "--", "--id", uni.presetId)

    const saveSecrets = (await ask("\n4) Cloudflare·메일 API 키와 개설자 학교 이메일을 .secrets.local(권한 0600)에 저장할까요? (Y/n)", "Y")).toLowerCase()
    rl.close()

    let secretsSaved = false
    if (saveSecrets !== "n" && saveSecrets !== "no") {
      const existing: Record<string, string> = {}
      for (const [k, val] of Object.entries(localSecrets())) if (val) existing[k] = val
      const readHidden = async (key: string, label: string, optional = false) => {
        const has = Boolean(existing[key])
        out(`   ${label}${has ? " (기존 값 유지하려면 빈칸 Enter)" : optional ? " (건너뛰려면 빈칸 Enter)" : ""}`)
        const val = await hiddenPrompt(key)
        if (val) existing[key] = val
        else if (!has && !optional) check(false, `${key} 값이 필요합니다.`)
      }
      await readHidden("CLOUDFLARE_API_TOKEN", "Cloudflare API 토큰")
      await readHidden("CLOUDFLARE_ACCOUNT_ID", "Cloudflare Account ID")
      await readHidden("CLOUDFLARE_ZONE_ID", "Cloudflare Zone ID (도메인 자동 탐색 가능)", true)
      if (emailProvider === "resend") await readHidden("RESEND_API_KEY", "Resend API 키")
      else if (emailProvider === "brevo") await readHidden("BREVO_API_KEY", "Brevo API 키")
      else {
        await readHidden("AWS_ACCESS_KEY_ID", "AWS Access Key ID")
        await readHidden("AWS_SECRET_ACCESS_KEY", "AWS Secret Access Key")
      }
      while (true) {
        out(`   개설자(총대) 본인 학교 이메일 (@${[...allowed].join(", @")})${existing.ADMIN_EMAIL ? " (기존 유지 시 Enter)" : ""}`)
        const raw = await hiddenPrompt("ADMIN_EMAIL")
        const candidate = raw || existing.ADMIN_EMAIL || ""
        try {
          existing.ADMIN_EMAIL = validateAndCanonicalizeEmail(candidate, uni, allowed).email
          break
        } catch {
          out(`   ${uni.nameKo} 허용 학생 이메일(@${[...allowed].join(", @")}, + 별칭 불가)만 사용할 수 있습니다. 다시 입력해 주세요.`)
        }
      }
      out("   실시간 보안 알림 웹훅 URL (Slack/Discord HTTPS URL, 선택 — 건너뛰려면 Enter)")
      const hook = await hiddenPrompt("ALERT_WEBHOOK_URL")
      if (hook) {
        const safe = safeWebhookUrl(hook)
        check(safe, "ALERT_WEBHOOK_URL은 공개 HTTPS URL이어야 합니다.")
        existing.ALERT_WEBHOOK_URL = safe
      }
      writeSecretsFile(existing)
      secretsSaved = true
      out("-> .secrets.local (권한 0600, Git 자동 제외) 저장 완료.")
    }

    out("\n설정 완료! 이제 아래 명령 한 줄로 학생 본인 확인부터 Cloudflare 배포·검증까지 자동 진행합니다:")
    out("  npm run launch\n")
    return report("PRESET_APPLIED", "npm run launch", {
      presetId: uni.presetId, school: uni.nameKo, customDomain, emailProvider, secretsSaved,
    })
  } finally {
    rl.close()
  }
})
