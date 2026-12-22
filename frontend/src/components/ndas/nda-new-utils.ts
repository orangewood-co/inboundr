import { useEffect, useRef } from "react"
import { useBlocker } from "@tanstack/react-router"
import { format } from "date-fns"

import { API_ORIGIN } from "@/lib/env"
import type {
  NdaDetail,
  NdaParty,
  NdaPartyKey,
  NdaSignerInput,
  NdaTemplateData,
  NdaTemplateKind,
} from "@/lib/ndas"

/** Same shape check the server applies (backend nda.service EMAIL_RE). */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function isValidEmail(value: string): boolean {
  return EMAIL_RE.test(value.trim())
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase()
}

function pad(value: number): string {
  return String(value).padStart(2, "0")
}

/** Local calendar date as yyyy-mm-dd (not UTC, so "today" matches the user's day). */
export function localDateValue(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function isoToLocalDateValue(iso: string | null | undefined): string {
  if (!iso) return ""
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? "" : localDateValue(date)
}

/** An expiry date means "until the end of that day" in the sender's timezone. */
export function expiryDateToIso(value: string): string | null {
  if (!value) return null
  const [year, month, day] = value.split("-").map(Number)
  if (!year || !month || !day) return null
  return new Date(year, month - 1, day, 23, 59, 59, 999).toISOString()
}

export function isAfterToday(value: string): boolean {
  return Boolean(value) && value > localDateValue()
}

/** "19 December 2026" for a yyyy-mm-dd value, for screen readers; null when empty or malformed. */
export function spokenDate(value: string): string | null {
  const [year, month, day] = value.split("-").map(Number)
  if (!year || !month || !day) return null
  return format(new Date(year, month - 1, day), "d MMMM yyyy")
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return "0 B"
  const units = ["B", "KB", "MB", "GB"]
  const index = Math.min(Math.floor(Math.log(size) / Math.log(1024)), units.length - 1)
  return `${(size / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

export function fileTitle(name: string): string {
  return name.replace(/\.pdf$/i, "").trim()
}

/** Focuses (and scrolls to) a field by id, or the first control inside a wrapper with that id. */
export function focusField(id: string) {
  const element = document.getElementById(id)
  if (!element) return
  const target =
    element.matches("input, textarea, button, select, [tabindex]")
      ? element
      : element.querySelector<HTMLElement>("input, textarea, button, select, [tabindex]")
  element.scrollIntoView({ block: "center", behavior: "smooth" })
  ;(target ?? element).focus({ preventScroll: true })
}

export function emptyParty(): NdaParty {
  return { name: "", address: "", signatoryName: "", signatoryTitle: "", signatoryEmail: "" }
}

/* ------------------------------------------------------------------ */
/* Delivery options shared by the template and upload flows             */
/* ------------------------------------------------------------------ */

export interface NdaDeliveryValues {
  message: string
  /** yyyy-mm-dd, empty for no expiry. */
  expiresOn: string
  reminderIntervalDays: number | null
  signingOrderEnabled: boolean
}

export function defaultDelivery(): NdaDeliveryValues {
  return { message: "", expiresOn: "", reminderIntervalDays: null, signingOrderEnabled: false }
}

export function validateDelivery(values: NdaDeliveryValues, idPrefix: string): Record<string, string> {
  const errors: Record<string, string> = {}
  if (values.expiresOn && !isAfterToday(values.expiresOn)) {
    errors[`${idPrefix}-expiry`] = "Choose an expiry date after today"
  }
  return errors
}

export function reminderToSelectValue(value: number | null): string {
  return value == null ? "off" : String(value)
}

export function selectValueToReminder(value: string): number | null {
  return value === "off" ? null : Number(value)
}

/* ------------------------------------------------------------------ */
/* Customers (counterparty prefill)                                     */
/* ------------------------------------------------------------------ */

export interface NdaCustomerOption {
  _id: string
  name: string
  company: string
  email: string
  address: string | null
  contactNumber: string | null
}

export async function fetchNdaCustomers(query: string, signal: AbortSignal): Promise<NdaCustomerOption[]> {
  const params = new URLSearchParams({ limit: "20" })
  if (query) params.set("search", query)
  const response = await fetch(`${API_ORIGIN}/api/v1/customers?${params}`, {
    credentials: "include",
    signal,
  })
  if (!response.ok) throw new Error("Unable to load customers")
  const data = (await response.json()) as { customers?: NdaCustomerOption[] }
  return data.customers ?? []
}

/** Keeps field errors in document order so the first invalid field gets focus. */
export function firstErrorId(errors: Record<string, string>, order: string[]): string | null {
  for (const id of order) if (errors[id]) return id
  return Object.keys(errors)[0] ?? null
}

export function describedBy(id: string, error?: string, hint?: unknown): string | undefined {
  if (error) return `${id}-error`
  if (hint) return `${id}-hint`
  return undefined
}

export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

/**
 * Asks before an in-app navigation, reload or tab close drops a dirty form.
 * Call `allowLeave` right before navigating away after a successful submit.
 */
export function useNdaLeaveGuard(dirty: boolean) {
  const dirtyRef = useRef(dirty)
  const leavingRef = useRef(false)
  useEffect(() => {
    dirtyRef.current = dirty
  }, [dirty])

  const blocker = useBlocker({
    shouldBlockFn: () => dirtyRef.current && !leavingRef.current,
    enableBeforeUnload: () => dirtyRef.current && !leavingRef.current,
    withResolver: true,
  })

  return {
    blocked: blocker.status === "blocked",
    stay: () => blocker.reset?.(),
    leave: () => blocker.proceed?.(),
    allowLeave: () => {
      leavingRef.current = true
    },
  }
}

/* ------------------------------------------------------------------ */
/* Template flow                                                        */
/* ------------------------------------------------------------------ */

export interface NdaTemplateFormValues {
  templateId: string
  effectiveDate: string
  partyA: NdaParty
  partyB: NdaParty
  purpose: string
  /** Kept as text while editing; parsed on submit. */
  termYears: string
  confidentialityYears: string
  governingLaw: string
  jurisdiction: string
  disclosingParty: NdaPartyKey
  title: string
  delivery: NdaDeliveryValues
  customerId: string | null
  /** Display name of the linked customer, when known. */
  customerLabel: string
}

export const PARTY_FIELDS = ["name", "address", "signatoryName", "signatoryTitle", "signatoryEmail"] as const

/** Field ids in on-screen order, used to focus the first invalid field. */
export const TEMPLATE_FIELD_ORDER = [
  "nda-template",
  ...PARTY_FIELDS.map((field) => `partyA-${field}`),
  ...PARTY_FIELDS.map((field) => `partyB-${field}`),
  "terms-effectiveDate",
  "terms-purpose",
  "terms-termYears",
  "terms-confidentialityYears",
  "terms-governingLaw",
  "terms-jurisdiction",
  "delivery-title",
  "delivery-expiry",
]

function asText(value: unknown): string {
  return typeof value === "string" ? value : ""
}

export function createTemplateFormValues(
  organization: Record<string, unknown> | undefined,
  user: { name?: string | null; email?: string | null } | null | undefined
): NdaTemplateFormValues {
  const contact = (organization?.defaultContact ?? {}) as Record<string, unknown>
  return {
    templateId: "",
    effectiveDate: localDateValue(),
    partyA: {
      name: asText(organization?.name),
      address: asText(organization?.address),
      signatoryName: user?.name || asText(contact.name),
      signatoryTitle: "",
      signatoryEmail: user?.email || asText(contact.email),
    },
    partyB: emptyParty(),
    purpose: "",
    termYears: "2",
    confidentialityYears: "3",
    governingLaw: "India",
    jurisdiction: "",
    disclosingParty: "partyA",
    title: "",
    delivery: defaultDelivery(),
    customerId: null,
    customerLabel: "",
  }
}

export function templateFormValuesFromNda(nda: NdaDetail): NdaTemplateFormValues {
  const data = nda.templateData
  return {
    templateId: nda.templateId ?? "",
    effectiveDate: data?.effectiveDate ?? localDateValue(),
    partyA: { ...emptyParty(), ...data?.partyA },
    partyB: { ...emptyParty(), ...data?.partyB },
    purpose: data?.purpose ?? "",
    termYears: String(data?.termYears ?? 2),
    confidentialityYears: String(data?.confidentialityYears ?? 3),
    governingLaw: data?.governingLaw ?? "India",
    jurisdiction: data?.jurisdiction ?? "",
    disclosingParty: data?.disclosingParty === "partyB" ? "partyB" : "partyA",
    title: nda.title,
    delivery: {
      message: nda.message ?? "",
      expiresOn: isoToLocalDateValue(nda.expiresAt),
      reminderIntervalDays: nda.reminderIntervalDays,
      signingOrderEnabled: nda.signingOrderEnabled,
    },
    customerId: nda.customerId,
    customerLabel: "",
  }
}

function parseYears(value: string): number | null {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 20 ? parsed : null
}

function trimParty(party: NdaParty): NdaParty {
  return {
    name: party.name.trim(),
    address: party.address.trim(),
    signatoryName: party.signatoryName.trim(),
    signatoryTitle: party.signatoryTitle.trim(),
    signatoryEmail: normalizeEmail(party.signatoryEmail),
  }
}

export function toTemplateData(values: NdaTemplateFormValues): NdaTemplateData {
  return {
    effectiveDate: values.effectiveDate,
    partyA: trimParty(values.partyA),
    partyB: trimParty(values.partyB),
    purpose: values.purpose.trim(),
    termYears: parseYears(values.termYears) ?? 2,
    confidentialityYears: parseYears(values.confidentialityYears) ?? 3,
    governingLaw: values.governingLaw.trim() || "India",
    jurisdiction: values.jurisdiction.trim(),
    disclosingParty: values.disclosingParty,
  }
}

/** Half-filled data for the live preview; the server fills blanks with stand-ins. */
export function toPreviewTemplateData(values: NdaTemplateFormValues): Partial<NdaTemplateData> {
  const data = toTemplateData(values)
  return {
    ...data,
    termYears: parseYears(values.termYears) ?? undefined,
    confidentialityYears: parseYears(values.confidentialityYears) ?? undefined,
  }
}

/** Mirrors the server's normalizeTemplateData checks so most mistakes are caught before submit. */
export function validateTemplateForm(
  values: NdaTemplateFormValues,
  hasTemplate: boolean
): Record<string, string> {
  const errors: Record<string, string> = {}
  if (!hasTemplate) errors["nda-template"] = "Choose a template"

  for (const key of ["partyA", "partyB"] as const) {
    const party = values[key]
    const who = key === "partyA" ? "your company" : "the counterparty"
    if (!party.name.trim()) errors[`${key}-name`] = `Enter the legal name of ${who}`
    if (!party.signatoryName.trim()) errors[`${key}-signatoryName`] = "Enter who signs on their behalf"
    if (!party.signatoryEmail.trim()) {
      errors[`${key}-signatoryEmail`] = "Enter the signatory's email"
    } else if (!isValidEmail(party.signatoryEmail)) {
      errors[`${key}-signatoryEmail`] = "Enter a valid email address"
    }
  }
  if (
    !errors["partyA-signatoryEmail"] &&
    !errors["partyB-signatoryEmail"] &&
    normalizeEmail(values.partyA.signatoryEmail) === normalizeEmail(values.partyB.signatoryEmail)
  ) {
    errors["partyB-signatoryEmail"] = "Each signatory needs a different email address"
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.effectiveDate)) {
    errors["terms-effectiveDate"] = "Choose the effective date"
  }
  if (!values.purpose.trim()) errors["terms-purpose"] = "Describe why information is being shared"
  if (parseYears(values.termYears) === null) {
    errors["terms-termYears"] = "Enter a whole number of years from 1 to 20"
  }
  if (parseYears(values.confidentialityYears) === null) {
    errors["terms-confidentialityYears"] = "Enter a whole number of years from 1 to 20"
  }
  if (!values.jurisdiction.trim()) errors["terms-jurisdiction"] = "Enter the courts' city or region"

  return { ...errors, ...validateDelivery(values.delivery, "delivery") }
}

/** Mirrors the server's default title so an emptied title can fall back to it. */
export function defaultTemplateTitle(kind: NdaTemplateKind | undefined, counterpartyName: string): string {
  const label = kind === "one_way" ? "NDA" : "Mutual NDA"
  return `${label} - ${counterpartyName.trim() || "Counterparty"}`
}

/* ------------------------------------------------------------------ */
/* Upload flow                                                          */
/* ------------------------------------------------------------------ */

export interface NdaUploadSignerDraft {
  /** Client-only key for stable React keys and field ids. */
  key: string
  name: string
  email: string
  role: string
}

export function newSignerDraft(patch: Partial<Omit<NdaUploadSignerDraft, "key">> = {}): NdaUploadSignerDraft {
  return { key: crypto.randomUUID(), name: "", email: "", role: "", ...patch }
}

export function isBlankSigner(signer: NdaUploadSignerDraft): boolean {
  return !signer.name.trim() && !signer.email.trim() && !signer.role.trim()
}

export function validateSigners(signers: NdaUploadSignerDraft[]): Record<string, string> {
  const errors: Record<string, string> = {}
  if (signers.length === 0) {
    errors["upload-signers"] = "Add at least one signer"
    return errors
  }
  const seen = new Set<string>()
  for (const signer of signers) {
    if (!signer.name.trim()) errors[`signer-${signer.key}-name`] = "Enter the signer's name"
    const email = normalizeEmail(signer.email)
    if (!email) {
      errors[`signer-${signer.key}-email`] = "Enter the signer's email"
    } else if (!isValidEmail(email)) {
      errors[`signer-${signer.key}-email`] = "Enter a valid email address"
    } else if (seen.has(email)) {
      errors[`signer-${signer.key}-email`] = "This email is already used by another signer"
    }
    if (email) seen.add(email)
  }
  return errors
}

export function toSignerInputs(signers: NdaUploadSignerDraft[]): NdaSignerInput[] {
  return signers.map((signer, index) => ({
    name: signer.name.trim(),
    email: normalizeEmail(signer.email),
    role: signer.role.trim(),
    order: index + 1,
  }))
}
