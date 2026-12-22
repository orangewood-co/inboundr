import type { StatusTone } from "@/components/status-badge"
import { API_ORIGIN } from "@/lib/env"

const API_BASE = `${API_ORIGIN}/api/v1/ndas`

export const NDA_MAX_PDF_BYTES = 15 * 1024 * 1024
export const NDA_MAX_SIGNERS = 10

/* ------------------------------------------------------------------ */
/* Types (mirror backend/src/services/nda.service.ts serializers)       */
/* ------------------------------------------------------------------ */

export type NdaStatus = "draft" | "sent" | "completed" | "declined" | "voided" | "expired"
/** "pending" = not emailed yet (draft, held back by signing order, or email failed). */
export type NdaSignerStatus = "pending" | "sent" | "viewed" | "signed" | "declined"
export type NdaFieldType = "signature" | "initials" | "date" | "name" | "company" | "title" | "text"
export type NdaKind = "mutual" | "one_way" | "custom"
export type NdaSource = "template" | "upload"
export type NdaTemplateKind = "mutual" | "one_way"
export type NdaPartyKey = "partyA" | "partyB"

export interface NdaSignerSummary {
  id: string
  name: string
  email: string
  role: string
  /** 1-based routing position; only enforced when signingOrderEnabled. */
  order: number
  status: NdaSignerStatus
}

export interface NdaSigner extends NdaSignerSummary {
  company: string
  title: string
  sentAt: string | null
  viewedAt: string | null
  consentAcceptedAt: string | null
  signedAt: string | null
  declinedAt: string | null
  declineReason: string | null
  signatureKind: "drawn" | "typed" | "uploaded" | null
  signedIp: string | null
  lastReminderAt: string | null
  reminderCount: number
  /** Set when the signature request email could not be delivered. */
  emailError: string | null
}

/**
 * Geometry is normalized to the visible page: x/y/width/height are fractions
 * (0..1) of the page width/height with the origin at the top-left corner.
 * `page` is 0-based.
 */
export interface NdaField {
  id: string
  signerId: string
  type: NdaFieldType
  page: number
  x: number
  y: number
  width: number
  height: number
  required: boolean
  label: string
  /** Text captured at signing; always null for signature/initials. */
  value: string | null
}

export interface NdaSummary {
  _id: string
  /** Human-readable id, e.g. "NDA-2026-0007". */
  reference: string
  title: string
  kind: NdaKind
  source: NdaSource
  status: NdaStatus
  counterpartyName: string
  customerId: string | null
  createdByUserId: string
  createdByName: string
  signers: NdaSignerSummary[]
  signerCount: number
  signedCount: number
  pageCount: number
  expiresAt: string | null
  sentAt: string | null
  completedAt: string | null
  archivedAt: string | null
  lastActivityAt: string | null
  createdAt: string | null
  updatedAt: string | null
}

export interface NdaParty {
  name: string
  address: string
  signatoryName: string
  signatoryTitle: string
  signatoryEmail: string
}

/** Variables substituted into a template. partyA is the sender's own company. */
export interface NdaTemplateData {
  /** yyyy-mm-dd */
  effectiveDate: string
  partyA: NdaParty
  partyB: NdaParty
  purpose: string
  termYears: number
  confidentialityYears: number
  governingLaw: string
  jurisdiction: string
  /** Only meaningful for one-way NDAs. */
  disclosingParty: NdaPartyKey
}

export interface NdaEvent {
  _id: string
  type: string
  actorType: "user" | "signer" | "system"
  actorName: string
  actorEmail: string
  signerId: string | null
  ip: string | null
  /** Ready-to-render sentence, e.g. "Signed by Priya Sharma". */
  description: string
  createdAt: string | null
}

export interface NdaDetail extends Omit<NdaSummary, "signers"> {
  /** Bumped by every draft write; echoed back on writes so the server can reject stale ones (409). */
  revision: number
  createdByEmail: string
  message: string
  signingOrderEnabled: boolean
  /** Days between automatic reminders (2, 3 or 7); null = off. */
  reminderIntervalDays: number | null
  templateId: string | null
  templateData: NdaTemplateData | null
  document: { originalName: string; size: number; sha256: string; pageCount: number }
  signedDocument: { size: number; sha256: string; generatedAt: string | null } | null
  signers: NdaSigner[]
  fields: NdaField[]
  declinedAt: string | null
  voidedAt: string | null
  voidReason: string | null
  expiredAt: string | null
  events: NdaEvent[]
}

export interface NdaTemplateClause {
  heading: string
  body: string
}

/** Strings may contain {{placeholders}}; see NdaTemplatesResponse.placeholders. */
export interface NdaTemplateContent {
  title: string
  preamble: string
  clauses: NdaTemplateClause[]
  closing: string
}

export interface NdaTemplate {
  /** "builtin:mutual", "builtin:one_way" or a custom template id. */
  id: string
  name: string
  description: string
  kind: NdaTemplateKind
  /** Built-in templates are read-only; duplicate them to customize. */
  builtin: boolean
  content: NdaTemplateContent
  updatedAt: string | null
}

export interface NdaTemplatePlaceholder {
  /** Used in template text as {{key}}. */
  key: string
  label: string
}

export interface NdaTemplatesResponse {
  templates: NdaTemplate[]
  placeholders: NdaTemplatePlaceholder[]
}

export interface NdaListResponse {
  ndas: NdaSummary[]
  total: number
  page: number
  limit: number
  totalPages: number
  /** Keys: all, archived and every NdaStatus. Status counts exclude archived. */
  counts: Record<string, number>
}

export interface NdaDeliveryResult {
  /** Signer ids that were emailed. */
  sent: string[]
  failed: Array<{ signerId: string; name: string; error: string }>
}

export interface NdaSignerInput {
  id?: string
  name: string
  email: string
  company?: string
  title?: string
  role?: string
  order?: number
}

export type NdaFieldInput = Omit<NdaField, "value">

export interface CreateNdaFromTemplateInput {
  source: "template"
  templateId: string
  templateData: NdaTemplateData
  title?: string
  message?: string
  customerId?: string | null
  expiresAt?: string | null
  reminderIntervalDays?: number | null
  signingOrderEnabled?: boolean
}

export interface CreateNdaFromUploadInput {
  source: "upload"
  file: { key: string; originalName: string }
  title?: string
  counterpartyName?: string
  message?: string
  customerId?: string | null
  expiresAt?: string | null
  reminderIntervalDays?: number | null
  signingOrderEnabled?: boolean
  signers?: NdaSignerInput[]
}

/**
 * Draft-only patch. Sending `templateData` regenerates the document and
 * resets signers and fields to the template's own signature blocks.
 */
export interface UpdateNdaInput {
  title?: string
  message?: string
  counterpartyName?: string
  customerId?: string | null
  expiresAt?: string | null
  reminderIntervalDays?: number | null
  signingOrderEnabled?: boolean
  signers?: NdaSignerInput[]
  fields?: NdaFieldInput[]
  templateId?: string
  templateData?: NdaTemplateData
  /** The revision this edit is based on; a mismatch is rejected with 409. */
  revision?: number
}

export type NdaDocumentVariant = "original" | "current" | "signed"

/* ------------------------------------------------------------------ */
/* Display metadata shared by every NDA surface                         */
/* ------------------------------------------------------------------ */

export const NDA_STATUS_META: Record<NdaStatus, { label: string; tone: StatusTone }> = {
  draft: { label: "Draft", tone: "neutral" },
  sent: { label: "Out for signature", tone: "info" },
  completed: { label: "Completed", tone: "success" },
  declined: { label: "Declined", tone: "destructive" },
  voided: { label: "Voided", tone: "neutral" },
  expired: { label: "Expired", tone: "warning" },
}

export const NDA_SIGNER_STATUS_META: Record<NdaSignerStatus, { label: string; tone: StatusTone }> = {
  pending: { label: "Not sent", tone: "neutral" },
  sent: { label: "Sent", tone: "info" },
  viewed: { label: "Viewed", tone: "warning" },
  signed: { label: "Signed", tone: "success" },
  declined: { label: "Declined", tone: "destructive" },
}

export const NDA_KIND_LABELS: Record<NdaKind, string> = {
  mutual: "Mutual NDA",
  one_way: "One-Way NDA",
  custom: "Uploaded PDF",
}

/**
 * Default field box sizes as fractions of the page (tuned for A4/Letter).
 * `fillable` fields take typed input from the signer; the rest are captured
 * automatically (signature image, initials image, signing date).
 */
export const NDA_FIELD_META: Record<
  NdaFieldType,
  { label: string; width: number; height: number; fillable: boolean }
> = {
  signature: { label: "Signature", width: 0.28, height: 0.055, fillable: false },
  initials: { label: "Initials", width: 0.1, height: 0.045, fillable: false },
  date: { label: "Date Signed", width: 0.18, height: 0.028, fillable: false },
  name: { label: "Full Name", width: 0.26, height: 0.028, fillable: true },
  company: { label: "Company", width: 0.26, height: 0.028, fillable: true },
  title: { label: "Title", width: 0.22, height: 0.028, fillable: true },
  text: { label: "Text", width: 0.26, height: 0.028, fillable: true },
}

export const NDA_FIELD_TYPES = Object.keys(NDA_FIELD_META) as NdaFieldType[]

/**
 * One color per signer, assigned by position, so a signer's fields look the
 * same in the editor, the signer list and the document preview. Fixed hues
 * (not theme tokens) because they must stay distinguishable from each other.
 */
export const NDA_SIGNER_COLORS = [
  "#2563eb",
  "#db2777",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#0891b2",
  "#dc2626",
  "#4d7c0f",
  "#c026d3",
  "#475569",
] as const

export function ndaSignerColor(index: number): string {
  return NDA_SIGNER_COLORS[((index % NDA_SIGNER_COLORS.length) + NDA_SIGNER_COLORS.length) % NDA_SIGNER_COLORS.length]
}

export const NDA_REMINDER_OPTIONS: Array<{ value: number | null; label: string }> = [
  { value: null, label: "Off" },
  { value: 2, label: "Every 2 Days" },
  { value: 3, label: "Every 3 Days" },
  { value: 7, label: "Every Week" },
]

/* ------------------------------------------------------------------ */
/* API client                                                           */
/* ------------------------------------------------------------------ */

/** The server answered with an error status. Network failures reject with a plain TypeError instead. */
export class NdaApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = "NdaApiError"
    this.status = status
  }
}

/** HTTP status of a failed NDA API call, or null when no response arrived. */
export function ndaErrorStatus(error: unknown): number | null {
  return error instanceof NdaApiError ? error.status : null
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: "include", ...init })
  const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null
  if (!response.ok) {
    throw new NdaApiError(body?.error ?? "Request failed", response.status)
  }
  return body as T
}

function json(method: string, payload?: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload ?? {}),
  }
}

async function requestBlob(url: string, init?: RequestInit): Promise<Blob> {
  const response = await fetch(url, { credentials: "include", ...init })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null
    throw new NdaApiError(body?.error ?? "Failed to load document", response.status)
  }
  return response.blob()
}

export function listNdas(
  params: { status?: string; q?: string; customerId?: string; page?: number; limit?: number } = {},
  signal?: AbortSignal
): Promise<NdaListResponse> {
  const search = new URLSearchParams()
  if (params.status && params.status !== "all") search.set("status", params.status)
  if (params.q?.trim()) search.set("q", params.q.trim())
  if (params.customerId) search.set("customerId", params.customerId)
  if (params.page) search.set("page", String(params.page))
  if (params.limit) search.set("limit", String(params.limit))
  const query = search.toString()
  return request<NdaListResponse>(query ? `${API_BASE}?${query}` : API_BASE, { signal })
}

export function getNda(id: string): Promise<NdaDetail> {
  return request<NdaDetail>(`${API_BASE}/${id}`)
}

export function createNda(
  payload: CreateNdaFromTemplateInput | CreateNdaFromUploadInput
): Promise<NdaDetail> {
  return request<NdaDetail>(API_BASE, json("POST", payload))
}

export function updateNda(id: string, payload: UpdateNdaInput): Promise<NdaDetail> {
  return request<NdaDetail>(`${API_BASE}/${id}`, json("PATCH", payload))
}

/** Drafts are deleted for good; anything already sent is archived instead. */
export function deleteNda(id: string): Promise<{ result: "deleted" | "archived" }> {
  return request(`${API_BASE}/${id}`, { method: "DELETE" })
}

export function restoreNda(id: string): Promise<{ success: boolean }> {
  return request(`${API_BASE}/${id}/restore`, json("POST"))
}

/** `revision` is the draft revision being sent; a mismatch is rejected with 409 and nothing is sent. */
export function sendNda(
  id: string,
  revision?: number
): Promise<{ nda: NdaDetail; delivery: NdaDeliveryResult }> {
  return request(`${API_BASE}/${id}/send`, json("POST", { revision }))
}

/** Omit signerId to remind everyone who is currently waiting to sign. */
export function remindNda(
  id: string,
  signerId?: string
): Promise<{ reminded: number; nda: NdaDetail }> {
  return request(`${API_BASE}/${id}/remind`, json("POST", signerId ? { signerId } : {}))
}

export function voidNda(id: string, reason: string): Promise<NdaDetail> {
  return request<NdaDetail>(`${API_BASE}/${id}/void`, json("POST", { reason }))
}

export function duplicateNda(id: string): Promise<NdaDetail> {
  return request<NdaDetail>(`${API_BASE}/${id}/duplicate`, json("POST"))
}

/** The signer's personal signing URL, for sharing outside email. */
export function getNdaSignerLink(id: string, signerId: string): Promise<{ url: string }> {
  return request(`${API_BASE}/${id}/signers/${signerId}/link`)
}

/** Fixes a signer's name/email after sending; their old link stops working. */
export function correctNdaSigner(
  id: string,
  signerId: string,
  payload: { name?: string; email?: string }
): Promise<{ nda: NdaDetail; delivery: NdaDeliveryResult }> {
  return request(`${API_BASE}/${id}/signers/${signerId}`, json("PATCH", payload))
}

/**
 * PDF bytes for an NDA. "current" (default) is the document as it stands:
 * signatures collected so far, or the certified copy once completed.
 * "signed" is only available for completed NDAs.
 */
export function fetchNdaDocument(
  id: string,
  variant: NdaDocumentVariant = "current",
  signal?: AbortSignal
): Promise<Blob> {
  return requestBlob(`${API_BASE}/${id}/document?variant=${variant}`, { signal })
}

export async function downloadNdaDocument(
  id: string,
  variant: NdaDocumentVariant,
  fileName: string
): Promise<void> {
  const blob = await requestBlob(`${API_BASE}/${id}/document?variant=${variant}&download=1`)
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = fileName
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export function listNdaTemplates(): Promise<NdaTemplatesResponse> {
  return request<NdaTemplatesResponse>(`${API_BASE}/templates`)
}

export interface NdaTemplateInput {
  name: string
  description?: string
  kind: NdaTemplateKind
  content: NdaTemplateContent
}

export function createNdaTemplate(payload: NdaTemplateInput): Promise<NdaTemplate> {
  return request<NdaTemplate>(`${API_BASE}/templates`, json("POST", payload))
}

export function updateNdaTemplate(id: string, payload: NdaTemplateInput): Promise<NdaTemplate> {
  return request<NdaTemplate>(`${API_BASE}/templates/${id}`, json("PUT", payload))
}

export function deleteNdaTemplate(id: string): Promise<{ success: boolean }> {
  return request(`${API_BASE}/templates/${id}`, { method: "DELETE" })
}

/**
 * Renders a template to PDF without saving anything. Pass `templateId`, or
 * `content` + `kind` for unsaved wording. Missing templateData values render
 * as bracketed stand-ins, so this is safe to call on a half-filled form.
 */
export function previewNdaTemplate(payload: {
  templateId?: string
  content?: NdaTemplateContent
  kind?: NdaTemplateKind
  templateData?: Partial<NdaTemplateData>
}): Promise<Blob> {
  return requestBlob(`${API_BASE}/templates/preview`, json("POST", payload))
}

/** Uploads a PDF and returns the `file` reference createNda expects. */
export async function uploadNdaPdf(file: File): Promise<{ key: string; originalName: string }> {
  if (file.type !== "application/pdf") {
    throw new Error("Only PDF documents can be uploaded")
  }
  if (file.size > NDA_MAX_PDF_BYTES) {
    throw new Error(`PDF must be ${NDA_MAX_PDF_BYTES / 1024 / 1024}MB or smaller`)
  }

  const presign = await request<{
    uploadUrl: string
    headers: Record<string, string>
    file: { key: string }
  }>(
    `${API_BASE}/uploads/presign`,
    json("POST", { fileName: file.name, contentType: file.type, size: file.size })
  )

  const upload = await fetch(presign.uploadUrl, {
    method: "PUT",
    headers: presign.headers,
    body: file,
  })
  if (!upload.ok) throw new Error(`Failed to upload ${file.name}`)

  return { key: presign.file.key, originalName: file.name }
}
