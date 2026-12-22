import SignaturePad from "signature_pad"
import "@fontsource/caveat/400.css"
import "@fontsource/great-vibes/400.css"
import "@fontsource/homemade-apple/400.css"
import "@fontsource/sacramento/400.css"

import type { DrawnStrokes, SignatureFontId } from "./draft"

/** Dark blue-black, close to a ballpoint pen. */
export const INK_COLOR = "#1b2440"

export interface SignatureFont {
  id: SignatureFontId
  family: string
  /** Evens out the very different x-heights of the faces in previews. */
  scale: number
}

export const SIGNATURE_FONTS: SignatureFont[] = [
  { id: "great-vibes", family: "Great Vibes", scale: 1.15 },
  { id: "caveat", family: "Caveat", scale: 1.05 },
  { id: "homemade-apple", family: "Homemade Apple", scale: 0.78 },
  { id: "sacramento", family: "Sacramento", scale: 1.3 },
]

export function signatureFont(id: SignatureFontId): SignatureFont {
  return SIGNATURE_FONTS.find((font) => font.id === id) ?? SIGNATURE_FONTS[0]
}

// The server accepts up to 512KB; staying far below keeps uploads fast on
// mobile data. 1200x400 is roughly 600x200 CSS pixels at 2x.
const MAX_WIDTH = 1200
const MAX_HEIGHT = 400
const MAX_BYTES = 300 * 1024
const ALPHA_THRESHOLD = 12

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  return canvas
}

function decodedSize(dataUrl: string): number {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1)
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0
  return (base64.length * 3) / 4 - padding
}

function inkBounds(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d", { willReadFrequently: true })
  if (!context) return null
  const { width, height } = canvas
  const { data } = context.getImageData(0, 0, width, height)
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < height; y += 1) {
    const row = y * width * 4
    for (let x = 0; x < width; x += 1) {
      if (data[row + x * 4 + 3] > ALPHA_THRESHOLD) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0) return null
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
}

/**
 * Crops a transparent canvas to its ink plus a small margin and downscales it
 * into a PNG data URL that fits the upload limit with room to spare.
 */
export function exportInk(source: HTMLCanvasElement): string {
  const bounds = inkBounds(source)
  if (!bounds) throw new Error("There is nothing to adopt yet.")

  const margin = Math.round(Math.max(bounds.width, bounds.height) * 0.04) + 4
  const left = Math.max(0, bounds.x - margin)
  const top = Math.max(0, bounds.y - margin)
  const width = Math.min(source.width, bounds.x + bounds.width + margin) - left
  const height = Math.min(source.height, bounds.y + bounds.height + margin) - top

  let scale = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height)
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const output = createCanvas(width * scale, height * scale)
    const context = output.getContext("2d")
    if (!context) break
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = "high"
    context.drawImage(source, left, top, width, height, 0, 0, output.width, output.height)
    const dataUrl = output.toDataURL("image/png")
    if (dataUrl.startsWith("data:image/png;base64,") && decodedSize(dataUrl) <= MAX_BYTES) return dataUrl
    scale *= 0.7
  }
  throw new Error("We couldn't prepare your signature. Please try again.")
}

/** Redraws pad strokes at a fixed, generous resolution regardless of the device. */
export function exportStrokes(strokes: DrawnStrokes, aspect: number): string {
  const renderWidth = 1600
  const scale = renderWidth / strokes.width
  const canvas = createCanvas(renderWidth, renderWidth / aspect)
  const pad = new SignaturePad(canvas, { backgroundColor: "rgba(0,0,0,0)", penColor: INK_COLOR })
  pad.off()
  canvas.getContext("2d")?.scale(scale, scale)
  pad.fromData(strokes.groups)
  return exportInk(canvas)
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("timeout")), ms)
    promise.then(
      (value) => {
        window.clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        window.clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    )
  })
}

/**
 * A glyph missing from the face makes the browser borrow it from the fallback
 * font; measuring against two different fallbacks reveals that. Only reliable
 * for scripts whose monospace and serif fallbacks differ, so it backs up
 * unwritableCharacters rather than replacing it.
 */
function faceCoversText(family: string, text: string): boolean {
  const context = createCanvas(1, 1).getContext("2d")
  if (!context) return true
  context.font = `40px "${family}", monospace`
  const withMonospace = context.measureText(text).width
  context.font = `40px "${family}", serif`
  const withSerif = context.measureText(text).width
  return Math.abs(withMonospace - withSerif) < 0.5
}

type CodeRange = [number, number]
const declaredRanges = new Map<string, CodeRange[]>()

/**
 * The code points the @font-face rules for `family` say it has. Each face is
 * split into per-script subsets, and a character outside all of them has no
 * glyph at all. Null when the rules aren't in the document yet.
 */
function familyRanges(family: string): CodeRange[] | null {
  const cached = declaredRanges.get(family)
  if (cached) return cached
  const ranges: CodeRange[] = []
  document.fonts.forEach((face) => {
    if (face.family.replace(/^["']|["']$/g, "") !== family) return
    for (const [, start, end] of face.unicodeRange.matchAll(/U\+([0-9a-f?]+)(?:-([0-9a-f]+))?/gi)) {
      ranges.push([parseInt(start.replace(/\?/g, "0"), 16), parseInt((end ?? start).replace(/\?/g, "f"), 16)])
    }
  })
  if (ranges.length === 0) return null
  declaredRanges.set(family, ranges)
  return ranges
}

/**
 * Characters in `text` that `font` cannot write, so the browser would draw them
 * in some other font. Empty when the style can write all of it.
 */
export function unwritableCharacters(text: string, font: SignatureFont): string[] {
  const ranges = familyRanges(font.family)
  if (!ranges) return []
  const missing = new Set<string>()
  for (const char of text.normalize("NFC")) {
    if (/[\s\p{Cf}]/u.test(char)) continue
    const code = char.codePointAt(0) ?? 0
    if (!ranges.some(([start, end]) => code >= start && code <= end)) missing.add(char)
  }
  return [...missing]
}

const UNWRITABLE_MESSAGE = "This style can't write some of these letters. Pick another style or draw instead."

/** Callers pass `text` NFC-normalized, the same string the style previews show. */
export async function renderTypedMark(text: string, font: SignatureFont): Promise<string> {
  let fontSize = 160
  const spec = (size: number) => `${size}px "${font.family}"`

  // Checked before loading: when no character falls in the face's ranges the
  // browser loads nothing, which would otherwise look like a network failure.
  if (unwritableCharacters(text, font).length > 0) throw new Error(UNWRITABLE_MESSAGE)
  // Never draw before the face is ready, or the canvas captures a fallback font.
  try {
    const faces = await withTimeout(document.fonts.load(spec(fontSize), text), 10_000)
    if (faces.length === 0 || !document.fonts.check(spec(fontSize), text)) throw new Error("not loaded")
  } catch {
    throw new Error("This style couldn't load. Check your connection, pick another style, or draw instead.")
  }
  if (!faceCoversText(font.family, text)) throw new Error(UNWRITABLE_MESSAGE)

  const probe = createCanvas(1, 1).getContext("2d")
  if (!probe) throw new Error("Your browser couldn't create the signature image.")
  probe.font = spec(fontSize)
  let metrics = probe.measureText(text)
  const naturalWidth = metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight
  if (naturalWidth > 4000) {
    fontSize = Math.floor((fontSize * 4000) / naturalWidth)
    probe.font = spec(fontSize)
    metrics = probe.measureText(text)
  }

  const padding = fontSize * 0.3
  const canvas = createCanvas(
    metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight + padding * 2,
    metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent + padding * 2
  )
  const context = canvas.getContext("2d")
  if (!context) throw new Error("Your browser couldn't create the signature image.")
  context.font = spec(fontSize)
  context.fillStyle = INK_COLOR
  context.textBaseline = "alphabetic"
  context.fillText(text, padding + metrics.actualBoundingBoxLeft, padding + metrics.actualBoundingBoxAscent)
  return exportInk(canvas)
}
