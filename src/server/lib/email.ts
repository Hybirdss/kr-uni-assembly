import { AwsClient } from "aws4fetch"
import type { Env } from "../env"

type MailEnv = Pick<
  Env,
  "MAIL_FROM" | "EMAIL_PROVIDER" | "RESEND_API_KEY" | "BREVO_API_KEY" | "AWS_ACCESS_KEY_ID" | "AWS_SECRET_ACCESS_KEY" | "AWS_SES_REGION"
>

export async function sendOtpEmail(
  env: MailEnv,
  to: string,
  otp: string,
  challengeId: string,
  purpose: "sign" | "withdraw" | "purge" | "organizer",
  shortKo: string,
) {
  const from = env.MAIL_FROM
  if ([to, from, shortKo].some(value => !value || /[\r\n\0]/.test(value)) ||
    from.toLowerCase().endsWith(".ac.kr") || !/^\d{6}$/.test(otp) || !/^[a-f\d-]{8,64}$/i.test(challengeId)) {
    throw new Error("Invalid mail parameters")
  }
  const ref = challengeId.slice(0, 8)
  const [title, label, note] = {
    sign: ["이메일 인증번호", "인증번호", ""],
    withdraw: ["이메일 인증번호", "인증번호", ""],
    purge: ["서명 명부 영구 파기 승인번호", "파기 승인번호", "본인이 요청하지 않았다면 즉시 관리자 비밀번호를 교체하세요."],
    organizer: ["개설자(총대) 학생 본인 확인 인증번호", "개설자 본인 확인 번호", "본인이 사이트 개설을 진행 중이 아니라면 이 메일을 무시하세요."],
  }[purpose]
  const subject = "[" + shortKo + "] " + title
  const text = label + " " + otp + "\n요청 번호 " + ref + (note ? "\n" + note : "")
  const html = "<p>" + label + " <strong>" + otp + "</strong></p><p>요청 번호 " + ref + "</p>" +
    (note ? "<p>" + note + "</p>" : "")
  if (/https?:\/\/|mailto:/i.test(text + html)) throw new Error("Forbidden link")
  const headers = {
    "Auto-Submitted": "auto-generated",
    "X-Auto-Response-Suppress": "All",
    "X-Entity-Ref-ID": challengeId,
  }
  const init = { method: "POST", signal: AbortSignal.timeout(5000), redirect: "manual" } as const
  const json = { "Content-Type": "application/json" }
  let response: Response
  if (env.EMAIL_PROVIDER === "resend" && env.RESEND_API_KEY) {
    response = await fetch("https://api.resend.com/emails", {
      ...init,
      headers: { ...json, Authorization: "Bearer " + env.RESEND_API_KEY, "Idempotency-Key": "otp:" + challengeId },
      body: JSON.stringify({ from, to: [to], subject, text, html, headers }),
    })
  } else if (env.EMAIL_PROVIDER === "brevo" && env.BREVO_API_KEY) {
    response = await fetch("https://api.brevo.com/v3/smtp/email", {
      ...init, headers: { ...json, "api-key": env.BREVO_API_KEY },
      body: JSON.stringify({ sender: { email: from }, to: [{ email: to }], subject, textContent: text, htmlContent: html, headers }),
    })
  } else if (env.EMAIL_PROVIDER === "ses" && env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY &&
    env.AWS_SES_REGION && /^[a-z]{2}-[a-z]+-[1-9]$/.test(env.AWS_SES_REGION)) {
    const region = env.AWS_SES_REGION
    const aws = new AwsClient({
      accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, service: "ses", region, retries: 0,
    })
    const part = (Data: string) => ({ Data, Charset: "UTF-8" })
    response = await aws.fetch("https://email." + region + ".amazonaws.com/v2/email/outbound-emails", {
      ...init, headers: json,
      body: JSON.stringify({
        FromEmailAddress: from, Destination: { ToAddresses: [to] },
        Content: { Simple: {
          Subject: part(subject), Body: { Text: part(text), Html: part(html) },
          Headers: Object.entries(headers).map(([Name, Value]) => ({ Name, Value })),
        } },
      }),
    })
  } else {
    throw new Error("Invalid mail configuration")
  }
  if (!response.ok) throw new Error("Mail unavailable")
}
