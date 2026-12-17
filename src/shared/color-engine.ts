type RGB = [number, number, number]

function linearRgb(hex: string): RGB {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new RangeError("Expected #RRGGBB")
  function channel(offset: number) {
    const x = parseInt(hex.slice(offset, offset + 2), 16) / 255
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  }
  return [channel(1), channel(3), channel(5)]
}

export function relativeLuminance(hex: string) {
  const [r, g, b] = linearRgb(hex)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrastRatio(first: string, second: string) {
  const a = relativeLuminance(first)
  const b = relativeLuminance(second)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function oklch(hex: string) {
  const [r, g, b] = linearRgb(hex)
  const l = Math.cbrt(0.4122214708*r + 0.5363325363*g + 0.0514459929*b)
  const m = Math.cbrt(0.2119034982*r + 0.6806995451*g + 0.1073969566*b)
  const s = Math.cbrt(0.0883024619*r + 0.2817188376*g + 0.6299787005*b)
  const a = 1.9779984951*l - 2.428592205*m + 0.4505937099*s
  const bAxis = 0.0259040371*l + 0.7827717662*m - 0.808675766*s
  return {
    lightness: 0.2104542553*l + 0.793617785*m - 0.0040720468*s,
    chroma: Math.hypot(a, bAxis),
    hue: (Math.atan2(bAxis, a) * 180 / Math.PI + 360) % 360,
  }
}

function encode(linear: number) {
  const x = Math.max(0, Math.min(1, linear))
  const srgb = x <= 0.0031308 ? 12.92*x : 1.055*x ** (1/2.4) - 0.055
  return Math.round(srgb * 255).toString(16).padStart(2, "0")
}

function toHex(lightness: number, chroma: number, hue: number) {
  const angle = hue * Math.PI / 180
  const a = chroma * Math.cos(angle)
  const b = chroma * Math.sin(angle)
  const l = (lightness + 0.3963377774*a + 0.2158037573*b) ** 3
  const m = (lightness - 0.1055613458*a - 0.0638541728*b) ** 3
  const s = (lightness - 0.0894841775*a - 1.291485548*b) ** 3
  return ("#" + encode(4.0767416621*l - 3.3077115913*m + 0.2309699292*s)
    + encode(-1.2684380046*l + 2.6097574011*m - 0.3413193965*s)
    + encode(-0.0041960863*l - 0.7034186147*m + 1.707614701*s)).toUpperCase()
}

function adjust(start: number, end: 0 | 1, chroma: number, hue: number, passes: (hex: string) => boolean) {
  const initial = toHex(start, chroma, hue)
  if (passes(initial)) return initial
  let fail = start
  let pass: number = end
  let best = end ? "#FFFFFF" : "#000000"
  for (let i = 0; i < 18; i++) {
    const mid = (fail + pass) / 2
    const hex = toHex(mid, chroma, hue)
    if (passes(hex)) {
      best = hex
      pass = mid
    } else {
      fail = mid
    }
  }
  return best
}

export function deriveThemeTokens(rawHex: string) {
  const { lightness, chroma, hue } = oklch(rawHex)
  const warm = hue >= 70 && hue <= 115 && chroma > 0.05
  const white = "#FFFFFF"
  const background = "#F8FAFC"
  const surfaceTint = toHex(0.97, Math.min(chroma, 0.025), hue)
  const canvasHue = warm ? 258 : hue
  const canvasChroma = Math.min(chroma, warm ? 0.04 : 0.16)
  const heroStart = adjust(warm ? 0.32 : 0.47, 0, canvasChroma, canvasHue, hex => contrastRatio(hex, white) >= 7)
  const heroEnd = adjust(warm ? 0.21 : 0.35, 0, canvasChroma, canvasHue, hex => contrastRatio(hex, white) >= 8.5)
  const primary = adjust(lightness, 0, chroma, hue, hex =>
    Math.max(contrastRatio(hex, white), contrastRatio(hex, "#000000")) >= 4.6)
  const onPrimary = contrastRatio(primary, white) >= 4.6 ? white : "#000000"
  const ink = adjust(0.39, 0, Math.min(chroma, 0.1), hue,
    hex => contrastRatio(hex, background) >= 5.5 && contrastRatio(hex, surfaceTint) >= 4.6)
  const focusRing = adjust(0.64, 0, chroma, hue,
    hex => contrastRatio(hex, white) >= 3.2 && contrastRatio(hex, background) >= 3.2)
  const accent = adjust(Math.max(lightness, 0.8), 1, chroma, hue, hex => contrastRatio(hex, heroStart) >= 3.2)
  return { heroStart, heroEnd, primary, onPrimary, ink, surfaceTint, focusRing, accent }
}

export type ThemeTokens = ReturnType<typeof deriveThemeTokens>

export function renderThemeCss(tokens: ThemeTokens) {
  const declarations = Object.entries(tokens).map(([key, value]) =>
    "  --" + key.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase()) + ": " + value + ";")
  return [":root {", ...declarations, "}", ""].join("\n")
}
