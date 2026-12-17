const utf8 = new TextEncoder()
const hmac = { name: "HMAC", hash: "SHA-256" }
export const PBKDF2_ITERATIONS = 100_000

function hex(buffer: ArrayBuffer) {
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, "0")).join("")
}

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}

function decode(encoded: string) {
  if (!/^[\w-]+={0,2}$/.test(encoded)) throw new Error("Invalid base64url")
  const bytes = Uint8Array.from(atob(encoded.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0))
  if (encode(bytes) !== encoded.replace(/=+$/, "")) throw new Error("Invalid base64url")
  return bytes
}

export async function hmacSha256Hex(secret: string, message: string) {
  const key = await crypto.subtle.importKey("raw", utf8.encode(secret), hmac, false, ["sign"])
  return hex(await crypto.subtle.sign("HMAC", key, utf8.encode(message)))
}

export async function safeEqual(a: string, b: string) {
  const key = await crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)), hmac, false, ["sign", "verify"])
  const mac = await crypto.subtle.sign("HMAC", key, utf8.encode(a))
  return crypto.subtle.verify("HMAC", key, mac, utf8.encode(b))
}

function piiKey(key: string, usage: "encrypt" | "decrypt") {
  const raw = decode(key)
  if (raw.length !== 32) throw new Error("Invalid encryption key")
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, [usage])
}

export async function encryptPiiField(keyB64u: string, plaintext: string, aad: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8.encode(aad) },
    await piiKey(keyB64u, "encrypt"), utf8.encode(plaintext))
  return "v1:" + encode(iv) + ":" + encode(new Uint8Array(ct))
}

export async function decryptPiiField(keyB64u: string, encoded: string, aad: string) {
  const parts = /^v1:([\w-]{16}):([\w-]+)$/.exec(encoded)
  if (!parts?.[1] || !parts[2]) throw new Error("Invalid ciphertext")
  const data = await crypto.subtle.decrypt({
    name: "AES-GCM", iv: decode(parts[1]), additionalData: utf8.encode(aad),
  }, await piiKey(keyB64u, "decrypt"), decode(parts[2]))
  return new TextDecoder("utf-8", { fatal: true }).decode(data)
}

export function generateOtp6() {
  const sample = new Uint32Array(1)
  let v: number
  do {
    v = crypto.getRandomValues(sample)[0]!
  } while (v >= 4_294_000_000)
  return String(v % 1_000_000).padStart(6, "0")
}

export function generateTokenB64u(bytes = 32) {
  return encode(crypto.getRandomValues(new Uint8Array(bytes)))
}

function validParams(password: string, iterations: number) {
  return password.length >= 8 && password.length <= 128 && iterations === PBKDF2_ITERATIONS
}

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const key = await crypto.subtle.importKey("raw", utf8.encode(password), "PBKDF2", false, ["deriveBits"])
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, 256)
  return encode(new Uint8Array(bits))
}

export async function hashAdminPassword(password: string, iterations = PBKDF2_ITERATIONS) {
  if (!validParams(password, iterations)) throw new RangeError("Invalid password parameters")
  const salt = generateTokenB64u(16)
  return ["pbkdf2_sha256", iterations, salt, await derive(password, decode(salt), iterations)].join("$")
}

export async function verifyAdminPassword(password: string, storedHash: string) {
  const match = /^pbkdf2_sha256\$(\d{6})\$([\w-]{22})\$([\w-]{43})$/.exec(storedHash)
  if (!match?.[2] || !match[3] || !validParams(password, Number(match[1]))) return false
  try {
    return await safeEqual(await derive(password, decode(match[2]), Number(match[1])), match[3])
  } catch {
    return false
  }
}
