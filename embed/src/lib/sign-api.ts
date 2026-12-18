import { API_ORIGIN } from "@/lib/env"

/**
 * Client for the public NDA signing API. The token in the page URL is the
 * signer's credential; every call is scoped to that one signer.
 * Mirrors backend/src/services/nda-signing.service.ts (serializeSigningSession).
 */

/**
 * - ready: this signer can review and sign now
 * - waiting: signing order is on and earlier signers have not finished
 * - signed: this signer is done, others are still pending
 * - completed: everyone signed; the certified copy can be downloaded
 * - declined / voided / expired: terminal, nothing left to do
 */
export type SigningState =
  | "ready"
  | "waiting"
  | "signed"
  | "completed"
  | "declined"
  | "voided"
  | "expired"

export type SigningFieldType =
  | "signature"
  | "initials"
  | "date"
  | "name"
  | "company"
  | "title"
  | "text"

/**
 * A field this signer must complete. Geometry is normalized to the visible
 * page: x/y/width/height are fractions (0..1) of the page width/height with
 * the origin at the top-left corner; `page` is 0-based.
 */
export interface SigningField {
  id: string
  type: SigningFieldType
  page: number
  x: number
  y: number
  width: number
  height: number
  required: boolean
  label: string
  /** Prefill for name/company/title fields; empty for everything else. */
  defaultValue: string
}

export type SignerStatus = "pending" | "sent" | "viewed" | "signed" | "declined"

export interface SigningSession {
  state: SigningState
  nda: {
    reference: string
    title: string
    kind: "mutual" | "one_way" | "custom"
    /** Optional note from the sender. */
    message: string
    pageCount: number
    sentAt: string | null
    expiresAt: string | null
    completedAt: string | null
    /** Only set when state is "voided". */
    voidReason: string | null
  }
  organization: {
    name: string
    logoUrl: string | null
    /** Hex color such as "#f5b400", or null. */
    primaryColor: string | null
  }
  sender: { name: string; email: string }
  signer: {
    id: string
    name: string
    email: string
    company: string
    title: string
    role: string
    status: SignerStatus
    /** Null until the signer agrees to electronic records and signatures. */
    consentAcceptedAt: string | null
    signedAt: string | null
  }
  parties: Array<{ name: string; role: string; status: SignerStatus; isYou: boolean }>
  /** Only populated when state is "ready". */
  fields: SigningField[]
  /** Changes whenever the rendered PDF changes; use it as a cache key. */
  documentVersion: string
  /** False for waiting/declined/voided/expired, where the PDF is withheld. */
  canViewDocument: boolean
}

export type SignatureKind = "drawn" | "typed" | "uploaded"

export interface SignatureImage {
  /** PNG data URL ("data:image/png;base64,..."), at most 512KB decoded. */
  dataUrl: string
  kind: SignatureKind
}

export interface SubmitSignaturePayload {
  /** Required when the signer has a signature field. */
  signature: SignatureImage | null
  /** Required when the signer has an initials field. */
  initials: SignatureImage | null
  /**
   * Values for name/company/title/text fields. Signature, initials and date
   * fields are omitted: the server stamps the images and the signing date.
   */
  fields: Array<{ id: string; value: string }>
  /** IANA zone used to render the signing date, e.g. "Asia/Kolkata". */
  timezone: string
}

function endpoint(token: string, suffix = ""): string {
  return `${API_ORIGIN}/api/v1/public/ndas/${encodeURIComponent(token)}${suffix}`
}

/** A response the API rejected. `status` tells a dead link (404) from a passing failure. */
export class SigningApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = "SigningApiError"
    this.status = status
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null
  if (!response.ok) {
    throw new SigningApiError(body?.error ?? "Something went wrong. Please try again.", response.status)
  }
  return body as T
}

function post(payload: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }
}

/** Loads the session. The first call also records that the signer opened it. */
export function getSigningSession(token: string): Promise<SigningSession> {
  return request<SigningSession>(endpoint(token))
}

/** Records agreement to electronic records and signatures. Idempotent. */
export function acceptSigningConsent(token: string): Promise<SigningSession> {
  return request<SigningSession>(endpoint(token, "/consent"), post({}))
}

export function submitSignature(
  token: string,
  payload: SubmitSignaturePayload
): Promise<SigningSession> {
  return request<SigningSession>(endpoint(token, "/sign"), post(payload))
}

export function declineSigning(token: string, reason: string): Promise<SigningSession> {
  return request<SigningSession>(endpoint(token, "/decline"), post({ reason }))
}

/**
 * PDF bytes of the document as it currently stands (earlier signers'
 * signatures are already stamped on; the certified copy once completed).
 * Only call when session.canViewDocument is true.
 */
export async function fetchSigningDocument(token: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(endpoint(token, "/document"), { signal })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null
    throw new Error(body?.error ?? "The document could not be loaded")
  }
  return response.arrayBuffer()
}

/** Direct link that downloads the document as a file. */
export function signingDocumentDownloadUrl(token: string): string {
  return endpoint(token, "/document?download=1")
}
