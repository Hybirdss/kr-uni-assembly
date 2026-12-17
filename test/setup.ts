/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations, type D1Migration } from "cloudflare:test"
import { env } from "cloudflare:workers"
import { beforeAll } from "vitest"
import type { Env } from "../src/server/env"
import { invalidateStats } from "../src/server/routes/public"

declare global {
  namespace Cloudflare {
    interface Env extends TestBindings {
      TEST_MIGRATIONS: D1Migration[]
    }
  }
}
type TestBindings = Omit<Env, "ASSETS">

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

export async function resetDb(db: D1Database) {
  await db.batch([
    db.prepare("DELETE FROM signatures"),
    db.prepare("DELETE FROM otp_challenges"),
    db.prepare("DELETE FROM rate_limits"),
    db.prepare("DELETE FROM daily_quotas"),
    db.prepare("DELETE FROM admin_sessions"),
    db.prepare("DELETE FROM admin_audit_logs"),
    db.prepare("DELETE FROM security_events"),
    db.prepare("DELETE FROM stats_counters"),
    db.prepare("INSERT INTO stats_counters (key, value) VALUES ('total', 0), ('enrolled', 0), ('alumni', 0)"),
  ])
  invalidateStats(db)
}
