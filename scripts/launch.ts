import { spawnSync } from "node:child_process"
import { check, cli, config, report, verifyOrganizerReceipt } from "./lib/state"

function step(index: string, label: string, args: string[]) {
  process.stderr.write(`\n[${index}] ${label}\n`)
  const res = spawnSync("npm", ["run", ...args], { stdio: "inherit", env: process.env })
  check(res.status === 0, `${label} 단계에서 중단되었습니다. 위 안내를 확인한 뒤 npm run launch 를 다시 실행하면 이어서 진행됩니다.`)
}

cli(import.meta.url, ["--skip-live"], async args => {
  const site = config()
  step("1/7", "환경 · Cloudflare 토큰 점검", ["doctor"])
  step("2/7", "메일 발신 도메인 DNS 점검 (SPF/DKIM/DMARC/MX)", ["verify:mail-dns"])

  let alreadyVerified = false
  try { verifyOrganizerReceipt(site.presetId); alreadyVerified = true } catch {}
  if (alreadyVerified) {
    process.stderr.write("\n[3/7] 개설자 학교 학생 본인 확인 — 이미 완료되어 건너뜁니다.\n")
  } else {
    step("3/7", "개설자 학교 학생 본인 확인 (6자리 이메일 OTP)", ["verify:organizer"])
  }

  step("4/7", "Cloudflare 리소스 자동 생성 (D1 · Turnstile · KR WAF · 도메인)", ["cf:provision"])
  step("5/7", "시크릿 안전 주입 (메일 키 · ADMIN_EMAIL · 암호화 키)", ["cf:secrets"])
  step("6/7", "로컬 전수 검증 · 해시 잠금 및 프로덕션 배포", ["deploy", "--", "--record-verified"])
  step("6/7", "Cloudflare Workers 배포 실행", ["deploy"])

  if (!args.includes("--skip-live")) {
    step("7/7", "라이브 접속 · 보안 헤더 · SEO 검증", ["verify:live", "--", "--url", "https://" + site.customDomain])
  }
  return report("DEPLOYED", "https://" + site.customDomain, { presetId: site.presetId, url: "https://" + site.customDomain })
})
