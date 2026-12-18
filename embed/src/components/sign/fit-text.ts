import { useEffect, useState } from "react"
import "@fontsource/ibm-plex-sans/400.css"

/*
 * Mirrors how the server stamps a text value into its field (stampText in
 * backend/src/services/nda-signed-pdf.service.ts): IBM Plex Sans at 62% of the
 * field height, kept between 6pt and 12pt, shrunk to fit the width down to
 * 6pt, then cut short with an ellipsis. Sizes are in PDF points; the overlay
 * scales them to the screen with --page-scale.
 */

const FONT = '"IBM Plex Sans"'
const PADDING = 2
const MIN_SIZE = 6
const MAX_SIZE = 12
const ELLIPSIS = "\u2026"
// Measured once at a large size and scaled, as the server's font metrics are.
const MEASURE_SIZE = 100

let context: CanvasRenderingContext2D | null | undefined

function widthAt(text: string, size: number): number {
  if (context === undefined) context = document.createElement("canvas").getContext("2d")
  if (!context) return text.length * size * 0.55
  context.font = `${MEASURE_SIZE}px ${FONT}, sans-serif`
  return (context.measureText(text).width * size) / MEASURE_SIZE
}

/** The value as the server sees it: composed, whitespace runs as one space. */
function stampable(value: string): string {
  return value
    .normalize("NFC")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim()
}

function truncate(text: string, size: number, maxWidth: number): string {
  if (widthAt(text, size) <= maxWidth) return text
  const chars = Array.from(text)
  let low = 0
  let high = chars.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (widthAt(chars.slice(0, middle).join("").trimEnd() + ELLIPSIS, size) <= maxWidth) low = middle
    else high = middle - 1
  }
  if (low === 0) return widthAt(ELLIPSIS, size) <= maxWidth ? ELLIPSIS : ""
  return chars.slice(0, low).join("").trimEnd() + ELLIPSIS
}

export interface FittedText {
  text: string
  /** Font size in points. */
  size: number
}

/** `width` and `height` are the field box in points. */
export function fitStampText(value: string, width: number, height: number): FittedText {
  const text = stampable(value)
  const padding = Math.min(PADDING, width / 4)
  const available = width - padding * 2
  let size = Math.min(MAX_SIZE, Math.max(MIN_SIZE, height * 0.62))
  if (!text || available <= 0) return { text: "", size }
  const natural = widthAt(text, size)
  if (natural > available) size = Math.max(MIN_SIZE, Math.floor(((size * available) / natural) * 100) / 100)
  return { text: truncate(text, size, available), size }
}

/** Re-renders once the face for `text` has loaded, so measurements use it. */
export function useStampFont(text: string): void {
  const [, setLoaded] = useState(0)
  useEffect(() => {
    const spec = `${MEASURE_SIZE}px ${FONT}`
    if (!text || document.fonts.check(spec, text)) return
    let alive = true
    document.fonts.load(spec, text).then(
      () => alive && setLoaded((count) => count + 1),
      () => undefined
    )
    return () => {
      alive = false
    }
  }, [text])
}
