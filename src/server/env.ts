import type { SiteConfig } from "../shared/schema"

export interface Env {
  DB: D1Database
  ASSETS: Fetcher
  RL_AUTH_IP?: RateLimit
  RL_READ_IP?: RateLimit
  ENVIRONMENT: "production" | "development" | "test"
  ALLOW_LOCAL_DEV_GEO_BYPASS?: string
  APP_ORIGIN: string
  EMAIL_PROVIDER: SiteConfig["emailProvider"]
  MAIL_FROM: string
  AWS_SES_REGION?: string
  DAILY_EMAIL_CAP: string
  PBKDF2_ITERATIONS?: string
  TURNSTILE_SITE_KEY: string
  TURNSTILE_SECRET_KEY: string
  HMAC_PEPPER: string
  PII_ENC_KEY: string
  OTP_PEPPER: string
  SESSION_PEPPER: string
  ADMIN_PASSWORD_HASH: string
  ADMIN_EMAIL?: string
  ALERT_WEBHOOK_URL?: string
  RESEND_API_KEY?: string
  BREVO_API_KEY?: string
  AWS_ACCESS_KEY_ID?: string
  AWS_SECRET_ACCESS_KEY?: string
  EXTRA_EMAIL_DOMAINS?: string
  DISABLED_EMAIL_DOMAINS?: string
  SIGNATURES_CLOSED?: string
}
