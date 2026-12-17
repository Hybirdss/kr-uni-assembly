import { createInterface } from "node:readline/promises"
import { inject, query, requireEmpty } from "./cf-secrets"
import { account, api } from "./lib/cf-api"
import { check, cli, report, target, update } from "./lib/state"

const guide = [
  "총대 본인 계정으로 Cloudflare·도메인·메일·저장소 권한과 복구 수단을 확인하고 2단계 인증을 켜세요.",
  "기존 운영자의 권한과 세션을 해제하고 새 메일 키와 새 총대 학교 이메일(ADMIN_EMAIL)을 0600 .secrets.local 또는 비공개 입력으로 준비한 뒤 npm run verify:organizer 로 학생 본인 확인을 마치세요.",
  "접수를 중단하고 운영 중이면 npm run handover:rotate -- --live 를 실행하세요. 서명이 없는 출시 전만 --pre-launch 를 사용하세요.",
  "총대만 .handover.local.json을 열어 /admin 로그인·건수·발송을 국내에서 확인하고 비밀번호를 안전하게 옮긴 뒤 파일을 삭제하세요.",
  "기존 키와 사본을 폐기하고 담당자·일시를 기록하세요. 이관 시 인프라를 파기하지 마세요.",
  "제출과 보관 종료 후 HANDOFF.md에 따라 /admin 영구 파기 후에만 npm run handover:purge-infra 를 실행하세요.",
].join("\n")

cli(import.meta.url, ["rotate", "guide", "purge-infra", "--pre-launch", "--live"], async args => {
  const [cmd, mode, extra] = args.filter(a => a !== "--json")
  check(cmd && !extra && (!mode || cmd === "rotate" && ["--live", "--pre-launch"].includes(mode)), "Check handover command")
  if (cmd === "guide") return report("HANDOVER_GUIDE", guide)
  check(cmd === "rotate" || cmd === "purge-infra", "Choose rotate, guide or purge-infra")
  const { site, w, db } = target()
  const base = account()
  const path = base + "/d1/database/" + db.database_id
  const remote = await api<{ name: string }>(path)
  check(remote.name === db.database_name, "D1 name mismatch")
  if (cmd === "rotate") {
    const metadata = await inject(mode === "--pre-launch" ? "pre-launch" : "live")
    await query("DELETE FROM admin_sessions")
    return report("ROTATED", "국내에서 /admin 로그인과 메일 발송을 확인하세요.", metadata)
  }
  check(process.stdin.isTTY && process.stderr.isTTY, "Interactive TTY required")
  const phrase = "DESTROY-" + site.presetId + "-INFRA"
  const input = createInterface({ input: process.stdin, output: process.stderr })
  try {
    const approved = await input.question("운영 대표자(총대)의 영구 파기 허락을 받았습니까? 계속하려면 APPROVE 입력: ")
    check(approved.trim() === "APPROVE", "Approval required")
    const answer = await input.question([site.customDomain, base, db.database_name, db.database_id, "영구 삭제 확인", phrase, ""].join(" "))
    check(answer === phrase, "Cancelled")
  } finally { input.close() }
  await requireEmpty()
  const secrets = base + "/workers/scripts/" + w.name + "/secrets"
  const names = await api<{ name: string }[]>(secrets)
  for (const key of ["PII_ENC_KEY", "HMAC_PEPPER"]) {
    if (names.some(s => s.name === key)) await api(secrets + "/" + key, "DELETE")
  }
  await api(path, "DELETE")
  update("PURGED", { verified_tree_sha256: null })
  return report("PURGED", "백업과 명부 사본을 별도 폐기하세요.")
})
