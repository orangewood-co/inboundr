/**
 * Turns an organization's brand color (any hex, possibly very light or very
 * dark) into an accent that is always readable on the light signing page.
 * Colors that cannot work as an accent fall back to the neutral stone palette.
 */

type Rgb = [number, number, number]

const WHITE: Rgb = [255, 255, 255]
const INK: Rgb = [28, 25, 23]

export interface SignTheme {
  /** Solid fill for primary buttons. */
  accent: string
  /** Text on `accent`; at least 4.5:1 against it. */
  onAccent: string
  /**
   * Accent for text, borders and icons. At least 4.5:1 against `accentSoft`
   * laid over white, the darkest surface it is drawn on (the "Signature
   * requested" pill, required fields on hover), and so against white too.
   */
  accentText: string
  accentSoft: string
  accentRing: string
}

// Mirrors the :root defaults in sign.css.
const NEUTRAL: SignTheme = {
  accent: "#1c1917",
  onAccent: "#ffffff",
  accentText: "#292524",
  accentSoft: "rgb(41 37 36 / 0.07)",
  accentRing: "rgb(41 37 36 / 0.28)",
}

function parseHex(value: string | null): Rgb | null {
  if (!value) return null
  const raw = value.trim().replace(/^#/, "")
  const hex = raw.length === 3 ? raw.split("").map((char) => char + char).join("") : raw
  if (!/^[0-9a-f]{6}$/i.test(hex)) return null
  const numeric = parseInt(hex, 16)
  return [(numeric >> 16) & 255, (numeric >> 8) & 255, numeric & 255]
}

function luminance([r, g, b]: Rgb): number {
  const [lr, lg, lb] = [r, g, b].map((channel) => {
    const scaled = channel / 255
    return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb
}

function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

function toHsl([r, g, b]: Rgb): [number, number, number] {
  const red = r / 255
  const green = g / 255
  const blue = b / 255
  const max = Math.max(red, green, blue)
  const min = Math.min(red, green, blue)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const delta = max - min
  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min)
  let h: number
  if (max === red) h = (green - blue) / delta + (green < blue ? 6 : 0)
  else if (max === green) h = (blue - red) / delta + 2
  else h = (red - green) / delta + 4
  return [h / 6, s, l]
}

function fromHsl(h: number, s: number, l: number): Rgb {
  if (s === 0) {
    const gray = Math.round(l * 255)
    return [gray, gray, gray]
  }
  const channel = (p: number, q: number, t: number) => {
    let hue = t
    if (hue < 0) hue += 1
    if (hue > 1) hue -= 1
    if (hue < 1 / 6) return p + (q - p) * 6 * hue
    if (hue < 1 / 2) return q
    if (hue < 2 / 3) return p + (q - p) * (2 / 3 - hue) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return [
    Math.round(channel(p, q, h + 1 / 3) * 255),
    Math.round(channel(p, q, h) * 255),
    Math.round(channel(p, q, h - 1 / 3) * 255),
  ]
}

/** Darkens a color until it reaches the given contrast against `background(color)`. */
function darken(rgb: Rgb, ratio: number, background: (color: Rgb) => Rgb): Rgb {
  const [h, s, start] = toHsl(rgb)
  let color = rgb
  for (let l = start; contrast(color, background(color)) < ratio && l > 0; l -= 0.02) {
    color = fromHsl(h, s, Math.max(0, l))
  }
  return color
}

const darkenForWhite = (rgb: Rgb, ratio: number) => darken(rgb, ratio, () => WHITE)

const SOFT_ALPHA = 0.08

/** `rgb` at `alpha` over white, rounded down: browsers round either way, and darker is the safe side. */
function overWhite(rgb: Rgb, alpha: number): Rgb {
  return rgb.map((channel) => Math.floor(channel * alpha + 255 * (1 - alpha))) as Rgb
}

const hex = (rgb: Rgb) => `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`
const alpha = ([r, g, b]: Rgb, value: number) => `rgb(${r} ${g} ${b} / ${value})`

export function signTheme(primaryColor: string | null): SignTheme {
  const brand = parseHex(primaryColor)
  if (!brand) return NEUTRAL
  const [, saturation] = toHsl(brand)
  // Near-white or grey brand colors would not read as an accent on white.
  if (contrast(brand, WHITE) < 1.5 || saturation < 0.1) return NEUTRAL

  let accent = brand
  let onAccent: Rgb
  if (contrast(brand, WHITE) >= 4.5) onAccent = WHITE
  else if (contrast(brand, INK) >= 4.5) onAccent = INK
  else {
    accent = darkenForWhite(brand, 4.5)
    onAccent = WHITE
  }

  // The tint is made from the text color itself, so it is recomputed as the text darkens.
  const accentText = darken(brand, 4.5, (color) => overWhite(color, SOFT_ALPHA))
  return {
    accent: hex(accent),
    onAccent: hex(onAccent),
    accentText: hex(accentText),
    accentSoft: alpha(accentText, SOFT_ALPHA),
    accentRing: alpha(accentText, 0.32),
  }
}

function themeVariables(theme: SignTheme): Record<string, string> {
  return {
    "--sign-accent": theme.accent,
    "--sign-on-accent": theme.onAccent,
    "--sign-accent-text": theme.accentText,
    "--sign-accent-soft": theme.accentSoft,
    "--sign-accent-ring": theme.accentRing,
  }
}

/**
 * Sets the accent on <html> so portalled dialogs and menus inherit it too.
 * Returns a cleanup that restores the stylesheet defaults.
 */
export function applySignTheme(theme: SignTheme, target: HTMLElement = document.documentElement): () => void {
  const variables = themeVariables(theme)
  for (const [name, value] of Object.entries(variables)) target.style.setProperty(name, value)
  return () => {
    for (const name of Object.keys(variables)) target.style.removeProperty(name)
  }
}
