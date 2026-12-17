import { account } from "./lib/cf-api"
import { check, cli, computeVerifiedTreeHash, Failure, migrate, report, run, state, target, testKey, update } from "./lib/state"

export function verifyTree(expected: string | null | undefined) {
  try {
    if (expected && expected === computeVerifiedTreeHash()) return
  } catch {}
  throw new Failure("Tree lock missing or changed. Run npm run deploy -- --record-verified", 2)
}

export function validateProduction() {
  const { w, db } = target()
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
