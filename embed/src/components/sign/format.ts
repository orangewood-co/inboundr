import type { SignerStatus, SigningField, SigningFieldType, SigningSession } from "@/lib/sign-api"

const DEFAULT_LABELS: Record<SigningFieldType, string> = {
  signature: "Signature",
  initials: "Initials",
  date: "Date signed",
  name: "Full name",
  company: "Company",
  title: "Title",
  text: "Text",
}

export const MAX_FIELD_LENGTH = 500

/** Multiples of the fit-to-width page size. */
export const ZOOM_LEVELS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5]

export function stepZoom(current: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_LEVELS.find((level) => level > current + 0.001) ?? current
  return [...ZOOM_LEVELS].reverse().find((level) => level < current - 0.001) ?? current
}

export function isTextField(field: SigningField): boolean {
  return field.type === "name" || field.type === "company" || field.type === "title" || field.type === "text"
}

export function isMarkField(field: SigningField): boolean {
  return field.type === "signature" || field.type === "initials"
}

export function fieldLabel(field: SigningField): string {
  return field.label.trim() || DEFAULT_LABELS[field.type]
}

/** Short call to action printed inside an empty field. */
export function fieldPrompt(field: SigningField): string {
  if (field.type === "signature") return "Sign"
  if (field.type === "initials") return "Initial"
  return fieldLabel(field)
}

/**
 * Fields the signer has to act on before finishing. Signature and initials
 * fields always count: the server stamps the adopted image on every one of
 * them, so each must be applied deliberately. Dates are filled in by the server.
 */
export function needsAction(field: SigningField): boolean {
  if (field.type === "date") return false
  return isMarkField(field) || field.required
}

export function sortFields(fields: SigningField[]): SigningField[] {
  return [...fields].sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x)
}

/** Same format the server stamps, so the preview matches the signed PDF. */
export function formatSigningDate(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric" }).format(date)
}

export function formatDate(iso: string): string {
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric" }).format(new Date(iso))
}

export function formatDeadline(iso: string, now: number): { label: string; urgency: string | null } {
  const deadline = new Date(iso)
  const label = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeStyle: "short" }).format(deadline)
  const days = Math.ceil((deadline.getTime() - now) / 86_400_000)
  if (days > 7 || days < 0) return { label, urgency: null }
  if (days <= 1) return { label, urgency: "Due within a day" }
  return { label, urgency: `${days} days left` }
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u
const PRINTABLE_SCRIPT = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}\p{Script=Inherited}]/u

/**
 * Letters and digits the signed PDF can't show. The server stamps text in IBM
 * Plex Sans, which covers Latin (with Vietnamese), Greek and Cyrillic; other
 * scripts would print as "?", so the server refuses them. It also refuses
 * rarer symbols this doesn't look for; this catches the common case early.
 */
export function unprintableCharacters(value: string): string[] {
  const found = new Set<string>()
  for (const char of value.normalize("NFC")) {
    if (LETTER_OR_DIGIT.test(char) && !PRINTABLE_SCRIPT.test(char)) found.add(char)
  }
  return [...found]
}

export function initialsFrom(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return ""
  const first = Array.from(words[0])[0] ?? ""
  const last = words.length > 1 ? (Array.from(words[words.length - 1])[0] ?? "") : ""
  return (first + last).toLocaleUpperCase()
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? ""
}

export function describeError(error: unknown, fallback: string): string {
  // fetch() rejects with a TypeError when the request never reached the server.
  if (error instanceof TypeError) return "We couldn't reach the server. Check your connection and try again."
  if (error instanceof Error && error.message) return error.message
  return fallback
}

export function isSigningSession(value: unknown): value is SigningSession {
  if (!value || typeof value !== "object") return false
  const candidate = value as Partial<SigningSession>
  return (
    typeof candidate.state === "string" &&
    Boolean(candidate.nda && candidate.signer && candidate.sender && candidate.organization) &&
    Array.isArray(candidate.parties) &&
    Array.isArray(candidate.fields)
  )
}

export function statusLabel(status: SignerStatus): string {
  switch (status) {
    case "signed":
      return "Signed"
    case "declined":
      return "Declined"
    case "viewed":
      return "Reviewing"
    case "sent":
      return "Awaiting signature"
    default:
      return "Not sent yet"
  }
}

export function listNames(names: string[]): string {
  return new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(names)
}
