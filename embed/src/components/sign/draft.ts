import type { PointGroup } from "signature_pad"

import type { SignatureImage, SigningField, SubmitSignaturePayload } from "@/lib/sign-api"

import { isMarkField, isTextField, MAX_FIELD_LENGTH, unprintableCharacters } from "./format"

/** Pen strokes in CSS pixels of a pad that was `width` pixels wide. */
export interface DrawnStrokes {
  groups: PointGroup[]
  width: number
}

export type SignatureFontId = "caveat" | "great-vibes" | "homemade-apple" | "sacramento"

export type MarkSource =
  | { kind: "drawn"; strokes: DrawnStrokes }
  | { kind: "typed"; text: string; fontId: SignatureFontId }

/** An adopted signature or set of initials, plus what produced it so it can be edited. */
export interface AdoptedMark {
  image: SignatureImage
  source: MarkSource
}

export type MarkKind = "signature" | "initials"

/** Everything the signer has done so far. Lives above the screens so nothing is lost. */
export interface SigningDraft {
  values: Record<string, string>
  signature: AdoptedMark | null
  initials: AdoptedMark | null
  /** Signature and initials fields the signer has applied their mark to. */
  applied: Record<string, true>
}

export const EMPTY_DRAFT: SigningDraft = { values: {}, signature: null, initials: null, applied: {} }

export function markKind(field: SigningField): MarkKind {
  return field.type === "initials" ? "initials" : "signature"
}

export function fieldValue(field: SigningField, draft: SigningDraft): string {
  return draft.values[field.id] ?? field.defaultValue
}

/** A text value the signed PDF can't print, even if it was prefilled. */
export function isFieldUnprintable(field: SigningField, draft: SigningDraft): boolean {
  return isTextField(field) && unprintableCharacters(fieldValue(field, draft)).length > 0
}

export function isFieldComplete(field: SigningField, draft: SigningDraft): boolean {
  if (field.type === "date") return true
  if (isMarkField(field)) return Boolean(draft[markKind(field)] && draft.applied[field.id])
  return fieldValue(field, draft).trim().length > 0 && !isFieldUnprintable(field, draft)
}

export function draftHasWork(draft: SigningDraft): boolean {
  return Boolean(draft.signature || draft.initials || Object.keys(draft.values).length > 0)
}

export function buildSubmitPayload(fields: SigningField[], draft: SigningDraft): SubmitSignaturePayload {
  const hasSignature = fields.some((field) => field.type === "signature")
  const hasInitials = fields.some((field) => field.type === "initials")
  return {
    signature: hasSignature && draft.signature ? draft.signature.image : null,
    initials: hasInitials && draft.initials ? draft.initials.image : null,
    fields: fields
      .filter(isTextField)
      .map((field) => ({ id: field.id, value: fieldValue(field, draft).trim().slice(0, MAX_FIELD_LENGTH) })),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }
}
