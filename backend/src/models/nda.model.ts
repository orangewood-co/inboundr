import mongoose, { Schema, type Document, type Types } from "mongoose";

export const NDA_STATUSES = [
  "draft",
  "sent",
  "completed",
  "declined",
  "voided",
  "expired",
] as const;
export type NdaStatus = (typeof NDA_STATUSES)[number];

export const NDA_SIGNER_STATUSES = [
  // Not emailed yet: the NDA is a draft, or signing order holds this signer back.
  "pending",
  "sent",
  "viewed",
  "signed",
  "declined",
] as const;
export type NdaSignerStatus = (typeof NDA_SIGNER_STATUSES)[number];

export const NDA_FIELD_TYPES = [
  "signature",
  "initials",
  "date",
  "name",
  "company",
  "title",
  "text",
] as const;
export type NdaFieldType = (typeof NDA_FIELD_TYPES)[number];

export const NDA_SOURCES = ["template", "upload"] as const;
export type NdaSource = (typeof NDA_SOURCES)[number];

export const NDA_KINDS = ["mutual", "one_way", "custom"] as const;
export type NdaKind = (typeof NDA_KINDS)[number];

export const NDA_SIGNATURE_KINDS = ["drawn", "typed", "uploaded"] as const;
export type NdaSignatureKind = (typeof NDA_SIGNATURE_KINDS)[number];

export const NDA_REMINDER_INTERVALS = [2, 3, 7] as const;

export interface INdaSignatureImage {
  /** S3 key of the adopted signature PNG. */
  key: string;
  kind: NdaSignatureKind;
}

export interface INdaSigner {
  id: string;
  name: string;
  email: string;
  company: string;
  title: string;
  /** Free-form label shown next to the signer, e.g. "Disclosing Party". */
  role: string;
  /** 1-based routing position; only enforced when signingOrderEnabled. */
  order: number;
  status: NdaSignerStatus;
  /** SHA-256 of the signing token; the lookup key for public requests. */
  tokenHash: string | null;
  /** Token encrypted at rest so the sender can copy the signing link again. */
  tokenEncrypted: string | null;
  sentAt: Date | null;
  viewedAt: Date | null;
  consentAcceptedAt: Date | null;
  signedAt: Date | null;
  declinedAt: Date | null;
  declineReason: string | null;
  signature: INdaSignatureImage | null;
  initials: INdaSignatureImage | null;
  signedIp: string | null;
  signedUserAgent: string | null;
  lastReminderAt: Date | null;
  reminderCount: number;
  /** Last delivery failure for the signature request email, if any. */
  emailError: string | null;
}

/**
 * A field placed on the document. Geometry is normalized to the visible page
 * box (0..1, origin top-left) so it is independent of render scale.
 */
export interface INdaField {
  id: string;
  signerId: string;
  type: NdaFieldType;
  /** 0-based page index. */
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  required: boolean;
  label: string;
  /** Text value captured at signing; signature/initials fields stay null. */
  value: string | null;
}

export interface INdaFile {
  key: string;
  originalName: string;
  size: number;
  sha256: string;
  pageCount: number;
}

export interface INdaSignedFile {
  key: string;
  size: number;
  sha256: string;
  generatedAt: Date;
}

export interface INdaParty {
  name: string;
  address: string;
  signatoryName: string;
  signatoryTitle: string;
  signatoryEmail: string;
}

export interface INdaTemplateData {
  effectiveDate: string;
  partyA: INdaParty;
  partyB: INdaParty;
  purpose: string;
  termYears: number;
  confidentialityYears: number;
  governingLaw: string;
  jurisdiction: string;
  /** Only meaningful for one-way NDAs. */
  disclosingParty: "partyA" | "partyB";
}

export interface INda extends Document {
  organizationId: Types.ObjectId;
  createdByUserId: string;
  createdByName: string;
  createdByEmail: string;
  reference: string;
  title: string;
  kind: NdaKind;
  source: NdaSource;
  /** "builtin:mutual", "builtin:one_way" or an NdaTemplate id. */
  templateId: string | null;
  templateData: INdaTemplateData | null;
  counterpartyName: string;
  customerId: Types.ObjectId | null;
  message: string;
  signingOrderEnabled: boolean;
  /** Days between automatic reminders; null disables them. */
  reminderIntervalDays: number | null;
  expiresAt: Date | null;
  status: NdaStatus;
  document: INdaFile;
  signedDocument: INdaSignedFile | null;
  signers: INdaSigner[];
  fields: INdaField[];
  sentAt: Date | null;
  completedAt: Date | null;
  declinedAt: Date | null;
  voidedAt: Date | null;
  voidReason: string | null;
  expiredAt: Date | null;
  archivedAt: Date | null;
  lastActivityAt: Date;
  /**
   * Bumped by every write to a draft and by sending. Draft writes are
   * conditional on the revision they read, so concurrent edits and a racing
   * send cannot overwrite each other.
   */
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

const signatureImageSchema = new Schema<INdaSignatureImage>(
  {
    key: { type: String, required: true },
    kind: { type: String, enum: NDA_SIGNATURE_KINDS, required: true },
  },
  { _id: false }
);

const signerSchema = new Schema<INdaSigner>(
  {
    id: { type: String, required: true },
    // Drafts may hold half-filled signers; completeness is checked on send.
    name: { type: String, default: "", trim: true, maxlength: 160 },
    email: { type: String, default: "", trim: true, lowercase: true, maxlength: 320 },
    company: { type: String, default: "", trim: true, maxlength: 200 },
    title: { type: String, default: "", trim: true, maxlength: 160 },
    role: { type: String, default: "Signer", trim: true, maxlength: 80 },
    order: { type: Number, default: 1, min: 1 },
    status: { type: String, enum: NDA_SIGNER_STATUSES, default: "pending" },
    tokenHash: { type: String, default: null },
    tokenEncrypted: { type: String, default: null },
    sentAt: { type: Date, default: null },
    viewedAt: { type: Date, default: null },
    consentAcceptedAt: { type: Date, default: null },
    signedAt: { type: Date, default: null },
    declinedAt: { type: Date, default: null },
    declineReason: { type: String, default: null, maxlength: 1000 },
    signature: { type: signatureImageSchema, default: null },
    initials: { type: signatureImageSchema, default: null },
    signedIp: { type: String, default: null },
    signedUserAgent: { type: String, default: null, maxlength: 512 },
    lastReminderAt: { type: Date, default: null },
    reminderCount: { type: Number, default: 0, min: 0 },
    emailError: { type: String, default: null, maxlength: 500 },
  },
  { _id: false }
);

const fieldSchema = new Schema<INdaField>(
  {
    id: { type: String, required: true },
    signerId: { type: String, required: true },
    type: { type: String, enum: NDA_FIELD_TYPES, required: true },
    page: { type: Number, required: true, min: 0 },
    x: { type: Number, required: true, min: 0, max: 1 },
    y: { type: Number, required: true, min: 0, max: 1 },
    width: { type: Number, required: true, min: 0, max: 1 },
    height: { type: Number, required: true, min: 0, max: 1 },
    required: { type: Boolean, default: true },
    label: { type: String, default: "", trim: true, maxlength: 80 },
    value: { type: String, default: null, maxlength: 500 },
  },
  { _id: false }
);

const fileSchema = new Schema<INdaFile>(
  {
    key: { type: String, required: true },
    originalName: { type: String, required: true, trim: true },
    size: { type: Number, required: true, min: 1 },
    sha256: { type: String, required: true },
    pageCount: { type: Number, required: true, min: 1 },
  },
  { _id: false }
);

const signedFileSchema = new Schema<INdaSignedFile>(
  {
    key: { type: String, required: true },
    size: { type: Number, required: true, min: 1 },
    sha256: { type: String, required: true },
    generatedAt: { type: Date, required: true },
  },
  { _id: false }
);

const ndaSchema = new Schema<INda>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    createdByUserId: { type: String, required: true, index: true },
    createdByName: { type: String, default: "", trim: true },
    createdByEmail: { type: String, default: "", trim: true, lowercase: true },
    reference: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    kind: { type: String, enum: NDA_KINDS, default: "custom" },
    source: { type: String, enum: NDA_SOURCES, required: true },
    templateId: { type: String, default: null },
    templateData: { type: Schema.Types.Mixed, default: null },
    counterpartyName: { type: String, default: "", trim: true, maxlength: 200 },
    customerId: { type: Schema.Types.ObjectId, ref: "Customer", default: null },
    message: { type: String, default: "", trim: true, maxlength: 2000 },
    signingOrderEnabled: { type: Boolean, default: false },
    reminderIntervalDays: { type: Number, default: null, min: 1, max: 30 },
    expiresAt: { type: Date, default: null },
    status: { type: String, enum: NDA_STATUSES, default: "draft", index: true },
    document: { type: fileSchema, required: true },
    signedDocument: { type: signedFileSchema, default: null },
    signers: { type: [signerSchema], default: [] },
    fields: { type: [fieldSchema], default: [] },
    sentAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    declinedAt: { type: Date, default: null },
    voidedAt: { type: Date, default: null },
    voidReason: { type: String, default: null, maxlength: 1000 },
    expiredAt: { type: Date, default: null },
    archivedAt: { type: Date, default: null },
    lastActivityAt: { type: Date, default: () => new Date() },
    revision: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, minimize: false }
);

ndaSchema.index({ organizationId: 1, reference: 1 }, { unique: true });
// The list sorts by { lastActivityAt: -1, _id: -1 }. These end in that sort so
// the default list, the status tabs and per-customer lists read in index order.
ndaSchema.index({ organizationId: 1, archivedAt: 1, lastActivityAt: -1, _id: -1 });
ndaSchema.index({ organizationId: 1, archivedAt: 1, status: 1, lastActivityAt: -1, _id: -1 });
ndaSchema.index({ organizationId: 1, customerId: 1, lastActivityAt: -1, _id: -1 });
// Public signing requests resolve the NDA by token hash.
ndaSchema.index({ "signers.tokenHash": 1 });
// Expiry and reminder sweeps scan in-flight NDAs only.
ndaSchema.index({ status: 1, expiresAt: 1 });

export const Nda = mongoose.model<INda>("Nda", ndaSchema);
