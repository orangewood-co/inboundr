import type { CSSProperties } from "react"
import type { DocumentProps } from "react-pdf"
import {
  BriefcaseBusinessIcon,
  Building2Icon,
  CalendarCheckIcon,
  CaseSensitiveIcon,
  SignatureIcon,
  TextCursorInputIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react"

import {
  NDA_FIELD_META,
  type NdaField,
  type NdaFieldInput,
  type NdaFieldType,
  type NdaSigner,
  type NdaSignerInput,
  type NdaSource,
} from "@/lib/ndas"

/** Mirrors NDA_MAX_FIELDS in backend/src/services/nda.service.ts. */
export const NDA_MAX_FIELDS = 200

/** Smallest box a field can be resized to, as fractions of the page. */
export const MIN_FIELD_WIDTH = 0.03
export const MIN_FIELD_HEIGHT = 0.015

/** Selectors for the data attributes the canvas puts on pages and fields. */
export const NDA_PAGE_SELECTOR = "[data-nda-page]"
export const NDA_FIELD_SELECTOR = "[data-nda-field]"
export const NDA_SCROLLER_SELECTOR = "[data-nda-scroller]"

export const NDA_FIELD_ICONS: Record<NdaFieldType, LucideIcon> = {
  signature: SignatureIcon,
  initials: CaseSensitiveIcon,
  date: CalendarCheckIcon,
  name: UserRoundIcon,
  company: Building2Icon,
  title: BriefcaseBusinessIcon,
  text: TextCursorInputIcon,
}

export type ResizeHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw"

export const RESIZE_HANDLES: ResizeHandle[] = [
  "nw",
  "n",
  "ne",
  "e",
  "se",
  "s",
  "sw",
  "w",
]

export const RESIZE_CURSORS: Record<ResizeHandle, string> = {
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  nw: "nwse-resize",
  se: "nwse-resize",
}

/** A signer as edited locally; list position is the signing order. */
export interface DraftSigner {
  id: string
  name: string
  email: string
  role: string
  company: string
  title: string
}

/** Page size in PDF points with the page's rotation applied. */
export interface PageSize {
  width: number
  height: number
}

/** Field geometry: fractions of the page, origin top-left. */
export interface FieldBox {
  x: number
  y: number
  width: number
  height: number
}

export interface SignerFieldCount {
  total: number
  signatures: number
}

export type SendIssueKind = "signers" | "name" | "email" | "signature"

export interface SendIssue {
  signerId: string | null
  kind: SendIssueKind
  message: string
}

/* ------------------------------------------------------------------ */
/* Geometry                                                             */
/* ------------------------------------------------------------------ */

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** Box for a new field of `type` centered on a page point, kept inside the page. */
export function placementBox(
  type: NdaFieldType,
  centerX: number,
  centerY: number
): FieldBox {
  const width = Math.min(NDA_FIELD_META[type].width, 1)
  const height = Math.min(NDA_FIELD_META[type].height, 1)
  return {
    x: clamp(centerX - width / 2, 0, 1 - width),
    y: clamp(centerY - height / 2, 0, 1 - height),
    width,
    height,
  }
}

/** Moves the edges named by `handle` by dx/dy (page fractions), clamped to the page. */
export function resizeBox(
  box: FieldBox,
  handle: ResizeHandle,
  dx: number,
  dy: number
): FieldBox {
  let left = box.x
  let top = box.y
  let right = box.x + box.width
  let bottom = box.y + box.height

  if (handle.includes("w"))
    left = clamp(box.x + dx, 0, Math.max(0, right - MIN_FIELD_WIDTH))
  if (handle.includes("e"))
    right = clamp(right + dx, Math.min(1, left + MIN_FIELD_WIDTH), 1)
  if (handle.includes("n"))
    top = clamp(box.y + dy, 0, Math.max(0, bottom - MIN_FIELD_HEIGHT))
  if (handle.includes("s"))
    bottom = clamp(bottom + dy, Math.min(1, top + MIN_FIELD_HEIGHT), 1)

  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Percent-based absolute positioning, so stored values never depend on zoom. */
export function boxStyle(box: FieldBox): CSSProperties {
  return {
    left: `${box.x * 100}%`,
    top: `${box.y * 100}%`,
    width: `${box.width * 100}%`,
    height: `${box.height * 100}%`,
  }
}

/** "#2563eb" + 0.2 -> "#2563eb33". Signer colors are always 6-digit hex. */
export function withAlpha(hex: string, alpha: number): string {
  const channel = Math.round(clamp(alpha, 0, 1) * 255)
  return `${hex}${channel.toString(16).padStart(2, "0")}`
}

/* ------------------------------------------------------------------ */
/* PDF rendering (editor and tracking viewer)                           */
/* ------------------------------------------------------------------ */

export type PdfDocument = Parameters<NonNullable<DocumentProps["onLoadSuccess"]>>[0]

/** Keeps a single page canvas under the ~16.7M pixel limit some browsers enforce. */
export const MAX_CANVAS_PIXELS = 16_000_000

/** Every page's size, read up front so unrendered pages can hold their place. */
export function readPdfPageSizes(pdf: PdfDocument): Promise<PageSize[]> {
  return Promise.all(
    Array.from({ length: pdf.numPages }, (_, index) =>
      pdf.getPage(index + 1).then((page) => {
        const view = page.getViewport({ scale: 1 })
        return { width: view.width, height: view.height }
      })
    )
  )
}

/** Device pixel ratio for a page canvas of this CSS size, capped at MAX_CANVAS_PIXELS. */
export function canvasPixelRatio(width: number, height: number): number {
  const ratio = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1
  if (width <= 0 || height <= 0) return ratio
  return Math.min(ratio, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)))
}

/* ------------------------------------------------------------------ */
/* Fields                                                               */
/* ------------------------------------------------------------------ */

export function fieldLabel(field: Pick<NdaField, "type" | "label">): string {
  const custom = field.type === "text" ? field.label.trim() : ""
  return custom || NDA_FIELD_META[field.type].label
}

export function createField(
  type: NdaFieldType,
  signerId: string,
  page: number,
  centerX: number,
  centerY: number
): NdaField {
  return {
    id: crypto.randomUUID(),
    signerId,
    type,
    page,
    ...placementBox(type, centerX, centerY),
    required: true,
    label: "",
    value: null,
  }
}

/**
 * Copy placed just below the original (or above it when there is no room),
 * so it never lands exactly on top of the field it was copied from.
 * `pageAspect` is page width / height, used to keep the gap visually even.
 */
export function duplicateField(field: NdaField, pageAspect: number): NdaField {
  const gap = 0.008 * pageAspect
  const below = field.y + field.height + gap
  const above = field.y - field.height - gap
  let y = below <= 1 - field.height ? below : above >= 0 ? above : field.y
  let x = field.x
  if (y === field.y) {
    x = clamp(field.x + 0.02, 0, 1 - field.width)
    y = clamp(field.y + 0.02 * pageAspect, 0, 1 - field.height)
  }
  return { ...field, id: crypto.randomUUID(), x, y, value: null }
}

export function serializeFields(fields: NdaField[]): NdaFieldInput[] {
  return fields.map((field) => ({
    id: field.id,
    signerId: field.signerId,
    type: field.type,
    page: field.page,
    x: field.x,
    y: field.y,
    width: field.width,
    height: field.height,
    required: field.required,
    label: field.label,
  }))
}

export function countFieldsBySigner(
  fields: NdaField[]
): Map<string, SignerFieldCount> {
  const counts = new Map<string, SignerFieldCount>()
  for (const field of fields) {
    const entry = counts.get(field.signerId) ?? { total: 0, signatures: 0 }
    entry.total += 1
    if (field.type === "signature") entry.signatures += 1
    counts.set(field.signerId, entry)
  }
  return counts
}

/* ------------------------------------------------------------------ */
/* Signers                                                              */
/* ------------------------------------------------------------------ */

export function toDraftSigners(signers: NdaSigner[]): DraftSigner[] {
  return [...signers]
    .sort((a, b) => a.order - b.order)
    .map((signer) => ({
      id: signer.id,
      name: signer.name,
      email: signer.email,
      role: signer.role,
      company: signer.company,
      title: signer.title,
    }))
}

export function emptySigner(patch: Partial<DraftSigner> = {}): DraftSigner {
  return {
    id: crypto.randomUUID(),
    name: "",
    email: "",
    role: "",
    company: "",
    title: "",
    ...patch,
  }
}

/** Signing order follows list order, starting at 1. */
export function serializeSigners(signers: DraftSigner[]): NdaSignerInput[] {
  return signers.map((signer, index) => ({
    id: signer.id,
    name: signer.name,
    email: signer.email,
    company: signer.company,
    title: signer.title,
    role: signer.role,
    order: index + 1,
  }))
}

export function signerLabel(
  signer: Pick<DraftSigner, "name">,
  index: number
): string {
  return signer.name.trim() || `Signer ${index + 1}`
}

/** Same rule as the server's EMAIL_RE, applied to the normalized address. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase()
}

/** Everything assertReadyToSend on the server would reject, phrased per signer. */
export function findSendIssues(
  signers: DraftSigner[],
  fields: NdaField[],
  source: NdaSource
): SendIssue[] {
  if (signers.length === 0) {
    return [
      {
        signerId: null,
        kind: "signers",
        message: "Add at least one signer before sending.",
      },
    ]
  }

  const detailsHint =
    source === "template" ? " Use Edit Details to change it." : ""
  const issues: SendIssue[] = []
  const seenEmails = new Map<string, string>()

  signers.forEach((signer, index) => {
    const label = signerLabel(signer, index)
    const email = normalizeEmail(signer.email)

    if (!signer.name.trim()) {
      issues.push({
        signerId: signer.id,
        kind: "name",
        message: `${label} needs a name.${detailsHint}`,
      })
    }
    if (!email) {
      issues.push({
        signerId: signer.id,
        kind: "email",
        message: `Add an email address for ${label}.${detailsHint}`,
      })
    } else if (!EMAIL_RE.test(email)) {
      issues.push({
        signerId: signer.id,
        kind: "email",
        message: `${signer.email.trim()} is not a valid email address for ${label}.${detailsHint}`,
      })
    } else if (seenEmails.has(email)) {
      issues.push({
        signerId: signer.id,
        kind: "email",
        message: `${label} has the same email address as ${seenEmails.get(email)}. Each signer needs their own.${detailsHint}`,
      })
    } else {
      seenEmails.set(email, label)
    }

    const hasSignature = fields.some(
      (field) => field.signerId === signer.id && field.type === "signature"
    )
    if (!hasSignature) {
      issues.push({
        signerId: signer.id,
        kind: "signature",
        message: `Place a signature field for ${label}.`,
      })
    }
  })

  return issues
}

/* ------------------------------------------------------------------ */
/* DOM helpers (event handlers only)                                    */
/* ------------------------------------------------------------------ */

export interface PagePoint {
  page: number
  rect: DOMRect
  /** Fractions of the page. */
  x: number
  y: number
}

/** The page under a viewport point, if any; ignores pointer-events: none elements. */
export function pageAtPoint(
  clientX: number,
  clientY: number
): PagePoint | null {
  for (const element of document.elementsFromPoint(clientX, clientY)) {
    const pageElement = element.closest<HTMLElement>(NDA_PAGE_SELECTOR)
    if (!pageElement) continue
    const rect = pageElement.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return null
    return {
      page: Number(pageElement.dataset.ndaPage),
      rect,
      x: (clientX - rect.left) / rect.width,
      y: (clientY - rect.top) / rect.height,
    }
  }
  return null
}

/** Center of the visible part of the page that fills most of the canvas viewport. */
export function visiblePageCenter(): PagePoint | null {
  const scroller = document.querySelector<HTMLElement>(NDA_SCROLLER_SELECTOR)
  if (!scroller) return null
  const view = scroller.getBoundingClientRect()

  let best: PagePoint | null = null
  let bestVisible = 0
  for (const pageElement of scroller.querySelectorAll<HTMLElement>(
    NDA_PAGE_SELECTOR
  )) {
    const rect = pageElement.getBoundingClientRect()
    const top = Math.max(rect.top, view.top)
    const bottom = Math.min(rect.bottom, view.bottom)
    const visible = bottom - top
    if (visible <= bestVisible || rect.height === 0) continue
    bestVisible = visible
    best = {
      page: Number(pageElement.dataset.ndaPage),
      rect,
      x: 0.5,
      y: ((top + bottom) / 2 - rect.top) / rect.height,
    }
  }
  return best
}

/**
 * The signer panel can be mounted twice (desktop aside + mobile sheet), so
 * pick the copy that is actually laid out.
 */
export function findVisibleElement(selector: string): HTMLElement | null {
  for (const element of document.querySelectorAll<HTMLElement>(selector)) {
    if (element.getClientRects().length > 0) return element
  }
  return null
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  )
}
