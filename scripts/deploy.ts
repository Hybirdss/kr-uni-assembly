import { account } from "./lib/cf-api"
import { check, cli, computeVerifiedTreeHash, Failure, migrate, report, run, state, target, testKey, update, verifyOrganizerReceipt } from "./lib/state"

export function verifyTree(expected: string | null | undefined) {
  try {
    if (expected && expected === computeVerifiedTreeHash()) return
  } catch {}
  throw new Failure("Tree lock missing or changed. Run npm run deploy -- --record-verified", 2)
}

export function validateProduction() {
  const { site, w, db } = target()
  verifyOrganizerReceipt(site.presetId)
  check(site.agendaItems.length > 0 && !/제1호 안건명을 입력하세요|대표자 성명|개인정보 보호책임자 성명|해당 대학 총학생회/.test(JSON.stringify(site)),
    "Replace placeholder agenda and organizer info in site.config.json before production deploy")
  const key = w.vars.TURNSTILE_SITE_KEY
  check(w.workers_dev === false && w.preview_urls === false && w.assets.run_worker_first === true &&
    key && /^[\w-]+$/.test(key) && !testKey.test(key), "Unsafe production Wrangler configuration")
  return db
}

export function gate() {
  const hash = computeVerifiedTreeHash()
  for (const task of ["skill:lint", "check:presets", "typecheck", "test", "build", "check:compliance"]) run("npm", "run", task)
  run("npx", "wrangler", "deploy", "--dry-run")
  verifyTree(hash)
  return hash
}

cli(import.meta.url, ["--record-verified"], async args => {
  if (args.includes("--record-verified")) {
    validateProduction()
    const hash = gate()
    update("VERIFIED_LOCAL", { verified_tree_sha256: hash })
    return report("VERIFIED_LOCAL", "npm run deploy", { verified_tree_sha256: hash })
  }
  const hash = state().verified_tree_sha256
  verifyTree(hash)
  const db = validateProduction()
  account()
  run("npm", "run", "build")
  run("npm", "run", "check:compliance")
  run("npx", "wrangler", "deploy", "--dry-run")
  verifyTree(hash)
  migrate(db.database_name)
  verifyTree(hash)
  run("npx", "wrangler", "deploy")
  update("DEPLOYED")
  return report("DEPLOYED", "npm run verify:live")
})
