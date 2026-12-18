import type {
  INdaTemplateData,
  NdaFieldType,
  NdaSignatureKind,
} from "../models/nda.model";
import type {
  INdaTemplateContent,
  NdaTemplateKind,
} from "../models/nda-template.model";

/** Thrown for PDFs we cannot work with (corrupt, encrypted, too many pages). */
export class NdaPdfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NdaPdfError";
  }
}

export type NdaPartyKey = "partyA" | "partyB";

/* ------------------------------------------------------------------ */
/* Template → PDF generation (services/nda-document-pdf.service.ts)    */
/* ------------------------------------------------------------------ */

/**
 * A field the generator placed on a signature block. Geometry uses the same
 * convention as INdaField: fractions of the page box, origin top-left.
 */
export interface GeneratedNdaField {
  party: NdaPartyKey;
  type: NdaFieldType;
  /** 0-based page index. */
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GenerateNdaDocumentInput {
  content: INdaTemplateContent;
  kind: NdaTemplateKind;
  data: INdaTemplateData;
  /** Human-readable id printed in the page footer, e.g. "NDA-2026-0007". */
  reference: string;
}

export interface GeneratedNdaDocument {
  buffer: Buffer;
  pageCount: number;
  fields: GeneratedNdaField[];
}

/* ------------------------------------------------------------------ */
/* Signed PDF assembly (services/nda-signed-pdf.service.ts)            */
/* ------------------------------------------------------------------ */

export interface SignedPdfSigner {
  id: string;
  name: string;
  email: string;
  company: string;
  title: string;
  role: string;
  /** PNG bytes of the adopted signature / initials; null until signed. */
  signatureImage: Buffer | null;
  initialsImage: Buffer | null;
  signatureKind: NdaSignatureKind | null;
  sentAt: Date | null;
  viewedAt: Date | null;
  consentAcceptedAt: Date | null;
  signedAt: Date | null;
  signedIp: string | null;
  signedUserAgent: string | null;
}

export interface SignedPdfField {
  signerId: string;
  type: NdaFieldType;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  value: string | null;
}

export interface SignedPdfEvent {
  /** Already humanized, e.g. "Signed by Priya Sharma". */
  description: string;
  actorName: string;
  actorEmail: string;
  ip: string | null;
  createdAt: Date;
}

export interface BuildSignedNdaPdfInput {
  original: Buffer;
  /**
   * "final" stamps every field, marks each page with the document id and
   * appends the certificate of completion. "preview" only stamps fields of
   * signers who have already signed, for showing in-progress documents.
   */
  mode: "final" | "preview";
  reference: string;
  title: string;
  organizationName: string;
  senderName: string;
  senderEmail: string;
  originalSha256: string;
  createdAt: Date;
  sentAt: Date | null;
  completedAt: Date | null;
  signers: SignedPdfSigner[];
  fields: SignedPdfField[];
  events: SignedPdfEvent[];
}

export interface BuiltSignedNdaPdf {
  buffer: Buffer;
  pageCount: number;
}

export interface InspectedPdf {
  pageCount: number;
}
