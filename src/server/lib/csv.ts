export const csvHeader = "\uFEFFstatus,name,student_id,department,email_domain,signed_at\r\n"

export function sanitizeCsvCell(raw: string) {
  const value = /^[\p{White_Space}\uFEFF]*[=+@|%\t\r\n-]/u.test(raw) ? "'" + raw : raw
  return /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value
}
