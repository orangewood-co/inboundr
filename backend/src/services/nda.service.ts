import crypto from "node:crypto";
import type { Request } from "express";
import mongoose, { type Types } from "mongoose";
import { embedOrigin } from "../config/origins.config";
import { decryptSecret, encryptSecret } from "../lib/crypto";
import { Customer } from "../models/customer.model";
import { DocumentSequence } from "../models/document-sequence.model";
import {
  NdaEvent,
  type INdaEvent,
  type NdaEventActorType,
  type NdaEventType,
} from "../models/nda-event.model";
import {
  NdaTemplate,
  type INdaTemplateContent,
  type NdaTemplateKind,
} from "../models/nda-template.model";
import {
  Nda,
  NDA_FIELD_TYPES,
  NDA_REMINDER_INTERVALS,
  NDA_STATUSES,
  type INda,
  type INdaField,
  type INdaFile,
  type INdaParty,
  type INdaSigner,
  type INdaTemplateData,
  type NdaFieldType,
  type NdaKind,
  type NdaStatus,
} from "../models/nda.model";
import { generateNdaDocumentPdf } from "./nda-document-pdf.service";
import type { GeneratedNdaField, NdaPartyKey } from "./nda-pdf.types";
import { NdaPdfError } from "./nda-pdf.types";
import { inspectPdf, isPrintableInSignedPdf } from "./nda-signed-pdf.service";
import { getBuiltinNdaTemplate } from "./nda-templates";
import {
  createUploadKey,
  deleteObject,
  getObjectBuffer,
  getObjectMetadata,
  keyBelongsToPrefix,
  putObjectBuffer,
} from "./storage.service";

export const NDA_STORAGE_SCOPE = "nda";
export const NDA_MAX_PDF_BYTES = 15 * 1024 * 1024;
export const NDA_MAX_PAGES = 100;
export const NDA_MAX_SIGNERS = 10;
export const NDA_MAX_FIELDS = 200;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Error whose message is safe to return to the client as-is. */
export class NdaError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "NdaError";
    this.statusCode = statusCode;
  }
}

export interface NdaActor {
  id: string;
  name: string;
  email: string;
}

export interface NdaRequestContext {
  ip: string | null;
  userAgent: string | null;
}

export function ndaRequestContext(req: Request): NdaRequestContext {
  const userAgent = String(req.header("user-agent") ?? "").slice(0, 512);
  return {
    ip: (req.ip || req.socket.remoteAddress || "").slice(0, 64) || null,
    userAgent: userAgent || null,
  };
}

/* ------------------------------------------------------------------ */
/* Small normalizers                                                    */
/* ------------------------------------------------------------------ */

function text(value: unknown, maxLength: number): string {
  return String(value ?? "").trim().slice(0, maxLength);
}

export function normalizeNdaEmail(value: unknown): string {
  return text(value, 320).toLowerCase();
}

export function isValidNdaEmail(value: string): boolean {
  return EMAIL_RE.test(value);
}

function clamp01(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(1, Math.max(0, parsed));
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseExpiry(value: unknown): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) throw new NdaError("Expiry date is invalid");
  return date;
}

function parseReminderInterval(value: unknown): number | null {
  if (value === null || value === undefined || value === "" || value === 0) return null;
  const parsed = Number(value);
  if (!(NDA_REMINDER_INTERVALS as readonly number[]).includes(parsed)) {
    throw new NdaError("Reminder interval is not supported");
  }
  return parsed;
}

function sha256(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

/* ------------------------------------------------------------------ */
/* Signing tokens                                                       */
/* ------------------------------------------------------------------ */

export function hashSigningToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function createSigningToken(): {
  token: string;
  tokenHash: string;
  tokenEncrypted: string;
} {
  const token = crypto.randomBytes(32).toString("base64url");
  return {
    token,
    tokenHash: hashSigningToken(token),
    tokenEncrypted: encryptSecret(token),
  };
}

export function signingUrlForToken(token: string): string {
  return `${embedOrigin}/sign/${token}`;
}

export function signingUrlForSigner(signer: Pick<INdaSigner, "tokenEncrypted">): string | null {
  if (!signer.tokenEncrypted) return null;
  try {
    return signingUrlForToken(decryptSecret(signer.tokenEncrypted));
  } catch (err) {
    console.error("Failed to decrypt NDA signing token:", err);
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Audit trail                                                          */
/* ------------------------------------------------------------------ */

/**
 * Appends an audit event. Events describe changes that are already committed,
 * so a failed write is logged and reported as `false`, never thrown: it must
 * not turn a stored signature (or any finished action) into an error.
 */
export async function recordNdaEvent(input: {
  nda: Pick<INda, "_id" | "organizationId">;
  type: NdaEventType;
  actorType: NdaEventActorType;
  actorUserId?: string | null;
  signerId?: string | null;
  actorName?: string | null;
  actorEmail?: string | null;
  context?: NdaRequestContext | null;
  metadata?: Record<string, unknown>;
}): Promise<boolean> {
  try {
    await NdaEvent.create({
      ndaId: input.nda._id,
      organizationId: input.nda.organizationId,
      type: input.type,
      actorType: input.actorType,
      actorUserId: input.actorUserId ?? null,
      signerId: input.signerId ?? null,
      actorName: input.actorName ?? "",
      actorEmail: input.actorEmail ?? "",
      ip: input.context?.ip ?? null,
      userAgent: input.context?.userAgent ?? null,
      metadata: input.metadata ?? {},
    });
    return true;
  } catch (err) {
    console.error(`Failed to record NDA ${input.type} event for ${String(input.nda._id)}:`, err);
    return false;
  }
}

const DOWNLOAD_EVENT_WINDOW_MS = 10 * 60 * 1000;

/**
 * Records a download unless the same party fetched the same copy within the
 * last few minutes, so repeated clicks cannot grow the audit trail (and the
 * certificate built from it) without bound.
 */
export async function recordNdaDownload(input: {
  nda: Pick<INda, "_id" | "organizationId">;
  variant: string;
  actor: { userId: string; name: string; email: string } | { signerId: string; name: string; email: string };
  context: NdaRequestContext;
}): Promise<void> {
  const { actor } = input;
  const party = "userId" in actor ? { actorUserId: actor.userId } : { signerId: actor.signerId };
  const recent = await NdaEvent.exists({
    ndaId: input.nda._id,
    type: "downloaded",
    ...party,
    "metadata.variant": input.variant,
    createdAt: { $gte: new Date(Date.now() - DOWNLOAD_EVENT_WINDOW_MS) },
  }).catch(() => null);
  if (recent) return;
  await recordNdaEvent({
    nda: input.nda,
    type: "downloaded",
    actorType: "userId" in actor ? "user" : "signer",
    ...party,
    actorName: actor.name,
    actorEmail: actor.email,
    context: input.context,
    metadata: { variant: input.variant },
  });
}

function userEvent(actor: NdaActor) {
  return {
    actorType: "user" as const,
    actorUserId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
  };
}

/** One-line, human-readable description used by the UI and the certificate. */
export function describeNdaEvent(event: Pick<INdaEvent, "type" | "actorName" | "metadata">): string {
  const who = event.actorName || "Someone";
  const metadata = event.metadata ?? {};
  const target = typeof metadata.signerName === "string" ? metadata.signerName : "";
  switch (event.type) {
    case "created":
      return `Created by ${who}`;
    case "sent":
      return target ? `Sent to ${target} for signature` : `Sent for signature by ${who}`;
    case "email_failed":
      return `Email to ${target || "a signer"} could not be delivered`;
    case "viewed":
      return `Viewed by ${who}`;
    case "consent_accepted":
      return `${who} agreed to use electronic records and signatures`;
    case "signed":
      return `Signed by ${who}`;
    case "declined":
      return `Declined by ${who}`;
    case "reminder_sent":
      return `Reminder sent to ${target || "pending signers"}`;
    case "link_copied":
      return `Signing link for ${target || "a signer"} copied by ${who}`;
    case "signer_updated": {
      const previous = typeof metadata.previousEmail === "string" ? metadata.previousEmail : "";
      const next = typeof metadata.email === "string" ? metadata.email : "";
      return previous && next && previous !== next
        ? `${who} changed ${target || "a signer"}'s email from ${previous} to ${next}`
        : `${who} updated the details for ${target || "a signer"}`;
    }
    case "voided":
      return `Voided by ${who}`;
    case "expired":
      return "Expired before all parties signed";
    case "completed":
      return "Completed: all parties have signed";
    case "downloaded":
      return `Downloaded by ${who}`;
    default:
      return String(event.type);
  }
}

/* ------------------------------------------------------------------ */
/* Reference numbers                                                    */
/* ------------------------------------------------------------------ */

async function nextNdaReference(organizationId: Types.ObjectId): Promise<string> {
  const year = String(new Date().getUTCFullYear());
  const sequence = await DocumentSequence.findOneAndUpdate(
    { organizationId, prefix: "NDA", fiscalYear: year },
    { $inc: { value: 1 }, $setOnInsert: { organizationId, prefix: "NDA", fiscalYear: year } },
    { returnDocument: "after", upsert: true, setDefaultsOnInsert: true }
  );
  return `NDA-${year}-${String(sequence.value).padStart(4, "0")}`;
}

/* ------------------------------------------------------------------ */
/* Input normalization                                                  */
/* ------------------------------------------------------------------ */

function normalizeParty(value: unknown, label: string): INdaParty {
  const raw = (value ?? {}) as Record<string, unknown>;
  const party: INdaParty = {
    name: text(raw.name, 200),
    address: text(raw.address, 500),
    signatoryName: text(raw.signatoryName, 160),
    signatoryTitle: text(raw.signatoryTitle, 160),
    signatoryEmail: normalizeNdaEmail(raw.signatoryEmail),
  };
  if (!party.name) throw new NdaError(`${label} name is required`);
  if (!party.signatoryName) throw new NdaError(`${label} signatory name is required`);
  if (!isValidNdaEmail(party.signatoryEmail)) {
    throw new NdaError(`${label} signatory email is invalid`);
  }
  return party;
}

function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Math.round(Number(value));
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function normalizeTemplateData(value: unknown): INdaTemplateData {
  const raw = (value ?? {}) as Record<string, unknown>;
  const effectiveDate = text(raw.effectiveDate, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) || Number.isNaN(Date.parse(effectiveDate))) {
    throw new NdaError("Effective date is required");
  }

  const data: INdaTemplateData = {
    effectiveDate,
    partyA: normalizeParty(raw.partyA, "Your company"),
    partyB: normalizeParty(raw.partyB, "Counterparty"),
    purpose: text(raw.purpose, 1000),
    termYears: boundedInt(raw.termYears, 2, 1, 20),
    confidentialityYears: boundedInt(raw.confidentialityYears, 3, 1, 20),
    governingLaw: text(raw.governingLaw, 120) || "India",
    jurisdiction: text(raw.jurisdiction, 120),
    disclosingParty: raw.disclosingParty === "partyB" ? "partyB" : "partyA",
  };
  if (!data.purpose) throw new NdaError("Purpose of disclosure is required");
  if (!data.jurisdiction) throw new NdaError("Jurisdiction is required");
  if (data.partyA.signatoryEmail === data.partyB.signatoryEmail) {
    throw new NdaError("Each signatory needs a different email address");
  }
  return data;
}

interface SignerInput {
  id?: unknown;
  name?: unknown;
  email?: unknown;
  company?: unknown;
  title?: unknown;
  role?: unknown;
  order?: unknown;
}

function freshSigner(input: {
  id?: string;
  name: string;
  email: string;
  company?: string;
  title?: string;
  role?: string;
  order: number;
}): INdaSigner {
  return {
    id: input.id || crypto.randomUUID(),
    name: input.name,
    email: input.email,
    company: input.company ?? "",
    title: input.title ?? "",
    role: input.role || "Signer",
    order: input.order,
    status: "pending",
    tokenHash: null,
    tokenEncrypted: null,
    sentAt: null,
    viewedAt: null,
    consentAcceptedAt: null,
    signedAt: null,
    declinedAt: null,
    declineReason: null,
    signature: null,
    initials: null,
    signedIp: null,
    signedUserAgent: null,
    lastReminderAt: null,
    reminderCount: 0,
    emailError: null,
  };
}

/**
 * Drafts may hold half-filled signers (the sender is still typing), so this
 * only shapes the data. Completeness is enforced in assertReadyToSend.
 */
export function normalizeSigners(value: unknown): INdaSigner[] {
  if (!Array.isArray(value)) throw new NdaError("Signers must be a list");
  if (value.length > NDA_MAX_SIGNERS) {
    throw new NdaError(`An NDA can have at most ${NDA_MAX_SIGNERS} signers`);
  }

  const seenIds = new Set<string>();
  return (value as SignerInput[]).map((raw, index) => {
    let id = text(raw?.id, 64);
    if (!id || seenIds.has(id)) id = crypto.randomUUID();
    seenIds.add(id);
    return freshSigner({
      id,
      name: text(raw?.name, 160),
      email: normalizeNdaEmail(raw?.email),
      company: text(raw?.company, 200),
      title: text(raw?.title, 160),
      role: text(raw?.role, 80),
      order: boundedInt(raw?.order, index + 1, 1, NDA_MAX_SIGNERS),
    });
  });
}

const MIN_FIELD_SIZE = 0.01;

export function normalizeFields(
  value: unknown,
  signers: Pick<INdaSigner, "id">[],
  pageCount: number
): INdaField[] {
  if (!Array.isArray(value)) throw new NdaError("Fields must be a list");
  if (value.length > NDA_MAX_FIELDS) {
    throw new NdaError(`An NDA can have at most ${NDA_MAX_FIELDS} fields`);
  }

  const signerIds = new Set(signers.map((signer) => signer.id));
  const seenIds = new Set<string>();

  return (value as Record<string, unknown>[]).map((raw) => {
    const type = String(raw?.type ?? "") as NdaFieldType;
    if (!NDA_FIELD_TYPES.includes(type)) throw new NdaError("Field type is not supported");

    const signerId = text(raw?.signerId, 64);
    if (!signerIds.has(signerId)) throw new NdaError("Every field must belong to a signer");

    const page = Math.floor(Number(raw?.page));
    if (!Number.isFinite(page) || page < 0 || page >= pageCount) {
      throw new NdaError("A field is placed on a page that does not exist");
    }

    const width = Math.max(MIN_FIELD_SIZE, clamp01(raw?.width));
    const height = Math.max(MIN_FIELD_SIZE, clamp01(raw?.height));
    // Keep the whole box on the page even if the client sent an overhang.
    const x = Math.min(clamp01(raw?.x), 1 - width);
    const y = Math.min(clamp01(raw?.y), 1 - height);

    let id = text(raw?.id, 64);
    if (!id || seenIds.has(id)) id = crypto.randomUUID();
    seenIds.add(id);

    return {
      id,
      signerId,
      type,
      page,
      x,
      y,
      width,
      height,
      // Signatures, initials and the signing date are never optional.
      required: type === "signature" || type === "initials" || type === "date" ? true : raw?.required !== false,
      label: text(raw?.label, 80),
      value: null,
    };
  });
}

async function resolveCustomerId(
  organizationId: Types.ObjectId,
  value: unknown
): Promise<Types.ObjectId | null> {
  const id = text(value, 64);
  if (!id) return null;
  if (!mongoose.Types.ObjectId.isValid(id)) throw new NdaError("Customer is invalid");
  const customer = await Customer.exists({ _id: id, organizationId });
  if (!customer) throw new NdaError("Customer not found", 404);
  return new mongoose.Types.ObjectId(id);
}

/* ------------------------------------------------------------------ */
/* Templates                                                            */
/* ------------------------------------------------------------------ */

export interface ResolvedNdaTemplate {
  id: string;
  name: string;
  kind: NdaTemplateKind;
  content: INdaTemplateContent;
}

export async function resolveNdaTemplate(
  organizationId: Types.ObjectId,
  templateId: unknown,
  options: { includeArchived?: boolean } = {}
): Promise<ResolvedNdaTemplate> {
  const id = text(templateId, 64);
  const builtin = getBuiltinNdaTemplate(id);
  if (builtin) {
    return { id: builtin.id, name: builtin.name, kind: builtin.kind, content: builtin.content };
  }
  if (!mongoose.Types.ObjectId.isValid(id)) throw new NdaError("Template not found", 404);

  const template = await NdaTemplate.findOne({
    _id: id,
    organizationId,
    ...(options.includeArchived ? {} : { archivedAt: null }),
  }).lean();
  if (!template) throw new NdaError("Template not found", 404);
  return {
    id: String(template._id),
    name: template.name,
    kind: template.kind,
    content: template.content,
  };
}

export function normalizeTemplateContent(value: unknown): INdaTemplateContent {
  const raw = (value ?? {}) as Record<string, unknown>;
  const title = text(raw.title, 200);
  if (!title) throw new NdaError("Template title is required");

  const rawClauses = Array.isArray(raw.clauses) ? raw.clauses : [];
  if (rawClauses.length > 60) throw new NdaError("A template can have at most 60 clauses");
  const clauses = (rawClauses as Record<string, unknown>[])
    .map((clause) => ({
      heading: text(clause?.heading, 200),
      body: text(clause?.body, 8000),
    }))
    .filter((clause) => clause.body);
  if (clauses.length === 0) throw new NdaError("A template needs at least one clause");

  return {
    title,
    preamble: text(raw.preamble, 8000),
    clauses,
    closing: text(raw.closing, 4000),
  };
}

function partySignerRole(kind: NdaTemplateKind, data: INdaTemplateData, party: NdaPartyKey): string {
  if (kind === "mutual") return party === "partyA" ? "First Party" : "Second Party";
  return data.disclosingParty === party ? "Disclosing Party" : "Receiving Party";
}

/** Template parties in signer order: partyA is always the first signer. */
const TEMPLATE_PARTIES: NdaPartyKey[] = ["partyA", "partyB"];

/**
 * Builds signers and auto-placed fields from a generated document. Existing
 * signer ids are reused so a regenerated draft keeps stable identities.
 */
function signersAndFieldsFromTemplate(input: {
  kind: NdaTemplateKind;
  data: INdaTemplateData;
  generated: GeneratedNdaField[];
  previousSigners?: INdaSigner[];
}): { signers: INdaSigner[]; fields: INdaField[] } {
  const signerIdByParty = new Map<NdaPartyKey, string>();

  const signers = TEMPLATE_PARTIES.map((party, index) => {
    const details = input.data[party];
    const signer = freshSigner({
      id: input.previousSigners?.[index]?.id,
      name: details.signatoryName,
      email: details.signatoryEmail,
      company: details.name,
      title: details.signatoryTitle,
      role: partySignerRole(input.kind, input.data, party),
      order: index + 1,
    });
    signerIdByParty.set(party, signer.id);
    return signer;
  });

  const fields: INdaField[] = input.generated.map((field) => ({
    id: crypto.randomUUID(),
    signerId: signerIdByParty.get(field.party)!,
    type: field.type,
    page: field.page,
    x: field.x,
    y: field.y,
    width: field.width,
    height: field.height,
    required: true,
    label: "",
    value: null,
  }));

  return { signers, fields };
}

/* ------------------------------------------------------------------ */
/* Storage                                                              */
/* ------------------------------------------------------------------ */

function ndaStorageKey(organizationId: Types.ObjectId, folder: string, fileName: string): string {
  return createUploadKey({
    scope: NDA_STORAGE_SCOPE,
    organizationId: String(organizationId),
    fileName,
    contentType: "application/pdf",
    size: 0,
    prefixParts: [folder],
  });
}

export function ndaSignatureStorageKey(organizationId: Types.ObjectId, fileName: string): string {
  return createUploadKey({
    scope: NDA_STORAGE_SCOPE,
    organizationId: String(organizationId),
    fileName,
    contentType: "image/png",
    size: 0,
    prefixParts: ["signatures"],
  });
}

export function ndaSignedStorageKey(organizationId: Types.ObjectId, fileName: string): string {
  return ndaStorageKey(organizationId, "signed", fileName);
}

function pdfFileName(title: string): string {
  const base = title.replace(/[^a-zA-Z0-9._ -]+/g, "").trim().slice(0, 100) || "NDA";
  return `${base}.pdf`;
}

/**
 * Stores bytes the server has already checked under a key only this NDA uses.
 * Nothing a client can write to (an upload URL, another NDA's file) is ever
 * referenced as an original.
 */
async function storeOriginal(
  organizationId: Types.ObjectId,
  buffer: Buffer,
  fields: { originalName: string; pageCount: number }
): Promise<INdaFile> {
  const key = ndaStorageKey(organizationId, "documents", fields.originalName);
  await putObjectBuffer({ key, body: buffer, contentType: "application/pdf" });
  return { key, originalName: fields.originalName, size: buffer.length, sha256: sha256(buffer), pageCount: fields.pageCount };
}

/** Deletes a stored original unless another NDA still points at it (drafts made before originals were per-NDA). */
async function releaseOriginal(organizationId: Types.ObjectId, key: string, ownerId: Types.ObjectId): Promise<void> {
  const shared = await Nda.exists({ organizationId, "document.key": key, _id: { $ne: ownerId } });
  if (!shared) await deleteObject(key);
}

/**
 * Loads the original PDF and checks it against the fingerprint taken when the
 * draft was created. The certificate prints that fingerprint, so a stored file
 * that no longer matches is never stamped or served.
 */
export async function loadNdaOriginal(nda: Pick<INda, "reference" | "document">): Promise<Buffer> {
  const buffer = await getObjectBuffer(nda.document.key);
  const actual = sha256(buffer);
  if (actual !== nda.document.sha256) {
    console.error(
      `Original of ${nda.reference} failed its integrity check: stored ${nda.document.sha256}, found ${actual} at ${nda.document.key}`
    );
    throw new NdaError("This document failed its integrity check and cannot be opened. Please contact support.", 500);
  }
  return buffer;
}

async function inspectUploadedPdf(buffer: Buffer): Promise<{ pageCount: number }> {
  if (buffer.length > NDA_MAX_PDF_BYTES) {
    throw new NdaError(`PDF must be ${NDA_MAX_PDF_BYTES / 1024 / 1024}MB or smaller`);
  }
  if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new NdaError("Only PDF documents can be sent for signature");
  }
  try {
    const { pageCount } = await inspectPdf(buffer);
    if (pageCount > NDA_MAX_PAGES) {
      throw new NdaError(`PDF can have at most ${NDA_MAX_PAGES} pages`);
    }
    return { pageCount };
  } catch (err) {
    if (err instanceof NdaError) throw err;
    if (err instanceof NdaPdfError) throw new NdaError(err.message);
    throw new NdaError("This PDF could not be read. Try re-exporting it and uploading again.");
  }
}

/* ------------------------------------------------------------------ */
/* Create / update drafts                                               */
/* ------------------------------------------------------------------ */

export interface NdaOrganizationRef {
  _id: Types.ObjectId;
}

function defaultTemplateTitle(template: ResolvedNdaTemplate, data: INdaTemplateData): string {
  const label = template.kind === "mutual" ? "Mutual NDA" : "NDA";
  return `${label} - ${data.partyB.name}`.slice(0, 200);
}

export async function createNdaDraft(input: {
  organization: NdaOrganizationRef;
  actor: NdaActor;
  body: Record<string, unknown>;
  context?: NdaRequestContext;
}): Promise<INda> {
  const { organization, actor, body } = input;
  const source = body.source === "upload" ? "upload" : "template";
  const expiresAt = parseExpiry(body.expiresAt);
  const reminderIntervalDays = parseReminderInterval(body.reminderIntervalDays);
  const customerId = await resolveCustomerId(organization._id, body.customerId);
  const message = text(body.message, 2000);

  let draft: Partial<INda> & { document: INdaFile };
  let uploadKey: string | null = null;

  if (source === "template") {
    const template = await resolveNdaTemplate(organization._id, body.templateId);
    const data = normalizeTemplateData(body.templateData);
    const reference = await nextNdaReference(organization._id);
    const generated = await generateNdaDocumentPdf({
      content: template.content,
      kind: template.kind,
      data,
      reference,
    });
    const title = text(body.title, 200) || defaultTemplateTitle(template, data);

    draft = {
      reference,
      title,
      kind: template.kind,
      source,
      templateId: template.id,
      templateData: data,
      counterpartyName: text(body.counterpartyName, 200) || data.partyB.name,
      document: await storeOriginal(organization._id, generated.buffer, {
        originalName: pdfFileName(title),
        pageCount: generated.pageCount,
      }),
      ...signersAndFieldsFromTemplate({ kind: template.kind, data, generated: generated.fields }),
    };
  } else {
    const file = (body.file ?? {}) as Record<string, unknown>;
    uploadKey = text(file.key, 600);
    if (!uploadKey || !keyBelongsToPrefix(uploadKey, [NDA_STORAGE_SCOPE, String(organization._id), "uploads"])) {
      throw new NdaError("Upload the PDF before creating the NDA");
    }

    // Checked before reading the file: the client chose what went into the upload.
    let stored: { contentType: string; size: number };
    try {
      stored = await getObjectMetadata(uploadKey);
    } catch {
      throw new NdaError("The uploaded PDF could not be found. Please upload it again.");
    }
    if (stored.size > NDA_MAX_PDF_BYTES) {
      throw new NdaError(`PDF must be ${NDA_MAX_PDF_BYTES / 1024 / 1024}MB or smaller`);
    }
    if (stored.size === 0) throw new NdaError("The uploaded PDF is empty. Please upload it again.");
    if (stored.contentType !== "application/pdf") {
      throw new NdaError("Only PDF documents can be sent for signature");
    }

    let buffer: Buffer;
    try {
      buffer = await getObjectBuffer(uploadKey);
    } catch {
      throw new NdaError("The uploaded PDF could not be found. Please upload it again.");
    }
    const { pageCount } = await inspectUploadedPdf(buffer);

    const originalName = text(file.originalName, 200) || "document.pdf";
    const title = text(body.title, 200) || originalName.replace(/\.pdf$/i, "");
    const signers = body.signers === undefined ? [] : normalizeSigners(body.signers);

    draft = {
      reference: await nextNdaReference(organization._id),
      title,
      kind: "custom" as NdaKind,
      source,
      templateId: null,
      templateData: null,
      counterpartyName: text(body.counterpartyName, 200),
      // The bytes validated above, not the upload: its URL stays writable for minutes.
      document: await storeOriginal(organization._id, buffer, { originalName, pageCount }),
      signers,
      fields: [],
    };
  }

  let nda: INda;
  try {
    nda = await Nda.create({
      ...draft,
      organizationId: organization._id,
      createdByUserId: actor.id,
      createdByName: actor.name,
      createdByEmail: actor.email,
      customerId,
      message,
      expiresAt,
      reminderIntervalDays,
      signingOrderEnabled: body.signingOrderEnabled === true,
      status: "draft",
    });
  } catch (err) {
    void deleteObject(draft.document.key).catch(() => undefined);
    throw err;
  }
  if (uploadKey) void deleteObject(uploadKey).catch(() => undefined);

  await recordNdaEvent({ nda, type: "created", ...userEvent(actor), context: input.context });
  return nda;
}

/* ------------------------------------------------------------------ */
/* Draft revisions                                                      */
/* ------------------------------------------------------------------ */

const DRAFT_CHANGED_MESSAGE =
  "This draft was changed somewhere else since you opened it. Reload it to get the latest version, then try again.";

/** Optional `revision` a client sends to say which version of the draft it edited. */
function expectedRevision(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new NdaError("Revision must be a whole number");
  }
  return value;
}

function assertDraftRevision(nda: INda, expected: unknown): void {
  const revision = expectedRevision(expected);
  if (revision !== null && revision !== (nda.revision ?? 0)) throw new NdaError(DRAFT_CHANGED_MESSAGE, 409);
}

/**
 * Matches the draft only as it was read. Drafts saved before revisions existed
 * have no field, which counts as revision 0.
 */
function draftAsRead(nda: INda): Record<string, unknown> {
  const revision = nda.revision ?? 0;
  return {
    _id: nda._id,
    organizationId: nda.organizationId,
    status: "draft",
    revision: revision === 0 ? { $in: [0, null] } : revision,
  };
}

/** Explains why a conditional draft write matched nothing. */
async function draftConflict(nda: INda, notDraftMessage: string): Promise<NdaError> {
  const current = await Nda.findOne({ _id: nda._id, organizationId: nda.organizationId }).select("status").lean();
  if (!current) return new NdaError("NDA not found", 404);
  if (current.status !== "draft") return new NdaError(notDraftMessage, 409);
  return new NdaError(DRAFT_CHANGED_MESSAGE, 409);
}

/**
 * Applies a PATCH to a draft as one conditional write: it lands only if the
 * draft is still a draft at the revision read here, so it can never touch an
 * NDA that was sent meanwhile or silently undo another editor's change.
 */
export async function updateNdaDraft(input: {
  nda: INda;
  body: Record<string, unknown>;
}): Promise<INda> {
  const { nda, body } = input;
  const notEditable = "Only drafts can be edited. Void this NDA and create a new one to change it.";
  if (nda.status !== "draft") throw new NdaError(notEditable, 409);
  assertDraftRevision(nda, body.revision);

  const set: Record<string, unknown> = {};
  let title = nda.title;
  if (body.title !== undefined) {
    title = text(body.title, 200);
    if (!title) throw new NdaError("Title is required");
    set.title = title;
  }
  if (body.message !== undefined) set.message = text(body.message, 2000);
  if (body.counterpartyName !== undefined) set.counterpartyName = text(body.counterpartyName, 200);
  if (body.customerId !== undefined) {
    set.customerId = await resolveCustomerId(nda.organizationId, body.customerId);
  }
  if (body.expiresAt !== undefined) set.expiresAt = parseExpiry(body.expiresAt);
  if (body.reminderIntervalDays !== undefined) {
    set.reminderIntervalDays = parseReminderInterval(body.reminderIntervalDays);
  }
  if (body.signingOrderEnabled !== undefined) {
    set.signingOrderEnabled = body.signingOrderEnabled === true;
  }

  let regeneratedKey: string | null = null;
  if (body.templateData !== undefined) {
    if (nda.source !== "template" || !nda.templateId) {
      throw new NdaError("Only template-based NDAs have editable agreement details");
    }
    // New wording moves the signature blocks, so the document, signers and
    // auto-placed fields are rebuilt together.
    const template = await resolveNdaTemplate(nda.organizationId, body.templateId ?? nda.templateId);
    const data = normalizeTemplateData(body.templateData);
    const generated = await generateNdaDocumentPdf({
      content: template.content,
      kind: template.kind,
      data,
      reference: nda.reference,
    });
    const rebuilt = signersAndFieldsFromTemplate({
      kind: template.kind,
      data,
      generated: generated.fields,
      previousSigners: nda.signers,
    });
    const document = await storeOriginal(nda.organizationId, generated.buffer, {
      originalName: pdfFileName(title),
      pageCount: generated.pageCount,
    });
    regeneratedKey = document.key;
    Object.assign(set, {
      templateId: template.id,
      templateData: data,
      kind: template.kind,
      document,
      signers: rebuilt.signers,
      fields: rebuilt.fields,
    });
    if (body.counterpartyName === undefined) set.counterpartyName = data.partyB.name;
  } else {
    let signers: INdaSigner[] = nda.signers;
    if (body.signers !== undefined) {
      signers = normalizeSigners(body.signers);
      set.signers = signers;
      // Drop fields that pointed at a removed signer.
      const signerIds = new Set(signers.map((signer) => signer.id));
      set.fields = nda.fields.filter((field) => signerIds.has(field.signerId));
    }
    if (body.fields !== undefined) {
      set.fields = normalizeFields(body.fields, signers, nda.document.pageCount);
    }
  }
  set.lastActivityAt = new Date();

  let updated: INda | null;
  try {
    updated = await Nda.findOneAndUpdate(
      draftAsRead(nda),
      { $set: set, $inc: { revision: 1 } },
      { returnDocument: "after", runValidators: true }
    );
  } catch (err) {
    if (regeneratedKey) void deleteObject(regeneratedKey).catch(() => undefined);
    throw err;
  }
  if (!updated) {
    if (regeneratedKey) void deleteObject(regeneratedKey).catch(() => undefined);
    throw await draftConflict(nda, notEditable);
  }
  // Only now does nothing point at the previous file.
  if (regeneratedKey) {
    void releaseOriginal(nda.organizationId, nda.document.key, nda._id).catch(() => undefined);
  }
  return updated;
}

/** Same position and size, to well within what a person can place by hand. */
function samePlacement(field: INdaField, placed: GeneratedNdaField): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  return (
    field.type === placed.type &&
    field.page === placed.page &&
    near(field.x, placed.x) &&
    near(field.y, placed.y) &&
    near(field.width, placed.width) &&
    near(field.height, placed.height)
  );
}

export async function duplicateNda(input: {
  nda: INda;
  actor: NdaActor;
  context?: NdaRequestContext;
}): Promise<INda> {
  const { nda, actor } = input;
  const reference = await nextNdaReference(nda.organizationId);

  const copySigners = () => {
    const signerIdMap = new Map<string, string>();
    const signers = nda.signers.map((signer) => {
      const copy = freshSigner({
        name: signer.name,
        email: signer.email,
        company: signer.company,
        title: signer.title,
        role: signer.role,
        order: signer.order,
      });
      signerIdMap.set(signer.id, copy.id);
      return copy;
    });
    const fields = nda.fields.map((field) => ({
      id: crypto.randomUUID(),
      signerId: signerIdMap.get(field.signerId)!,
      type: field.type,
      page: field.page,
      x: field.x,
      y: field.y,
      width: field.width,
      height: field.height,
      required: field.required,
      label: field.label,
      value: null,
    }));
    return { signers, fields };
  };

  let kind = nda.kind;
  let document: INdaFile;
  let parties: { signers: INdaSigner[]; fields: INdaField[] };
  if (nda.source === "template" && nda.templateId && nda.templateData) {
    // A generated document prints its reference in every footer, so the copy is
    // generated afresh for its own reference rather than copied.
    let template: ResolvedNdaTemplate;
    try {
      template = await resolveNdaTemplate(nda.organizationId, nda.templateId, { includeArchived: true });
    } catch {
      throw new NdaError("The template this NDA was made from no longer exists, so it cannot be duplicated", 409);
    }
    const generated = await generateNdaDocumentPdf({
      content: template.content,
      kind: template.kind,
      data: nda.templateData,
      reference,
    });
    kind = template.kind;
    document = await storeOriginal(nda.organizationId, generated.buffer, {
      originalName: nda.document.originalName,
      pageCount: generated.pageCount,
    });
    // The source's fields (including any the sender added or moved) carry over
    // only if the template still puts every signature block where it was; a
    // template edited since then gets freshly placed fields instead.
    const sameLayout =
      generated.pageCount === nda.document.pageCount &&
      generated.fields.every((placed) =>
        nda.fields.some(
          (field) =>
            field.signerId === nda.signers[TEMPLATE_PARTIES.indexOf(placed.party)]?.id &&
            samePlacement(field, placed)
        )
      );
    parties = sameLayout
      ? copySigners()
      : signersAndFieldsFromTemplate({ kind: template.kind, data: nda.templateData, generated: generated.fields });
  } else {
    document = await storeOriginal(nda.organizationId, await loadNdaOriginal(nda), {
      originalName: nda.document.originalName,
      pageCount: nda.document.pageCount,
    });
    parties = copySigners();
  }

  let copy: INda;
  try {
    copy = await Nda.create({
      organizationId: nda.organizationId,
      createdByUserId: actor.id,
      createdByName: actor.name,
      createdByEmail: actor.email,
      reference,
      title: `${nda.title} (Copy)`.slice(0, 200),
      kind,
      source: nda.source,
      templateId: nda.templateId,
      templateData: nda.templateData,
      counterpartyName: nda.counterpartyName,
      customerId: nda.customerId,
      message: nda.message,
      signingOrderEnabled: nda.signingOrderEnabled,
      reminderIntervalDays: nda.reminderIntervalDays,
      expiresAt: null,
      status: "draft",
      document,
      ...parties,
    });
  } catch (err) {
    void deleteObject(document.key).catch(() => undefined);
    throw err;
  }

  await recordNdaEvent({
    nda: copy,
    type: "created",
    ...userEvent(actor),
    context: input.context,
    metadata: { duplicatedFrom: nda.reference },
  });
  return copy;
}

/* ------------------------------------------------------------------ */
/* Sending                                                              */
/* ------------------------------------------------------------------ */

/**
 * A signer's name and role are printed on the signed copy and its certificate.
 * Text the PDF fonts cannot draw would come out as "?", so it is refused here
 * (drafts may still hold it) rather than stamped.
 */
export async function assertSignerPrintable(signer: Pick<INdaSigner, "name" | "role">): Promise<void> {
  if (!(await isPrintableInSignedPdf(signer.name))) {
    throw new NdaError(
      `"${signer.name}" can't be printed on the signed PDF yet. Enter this signer's name in Latin letters.`
    );
  }
  if (!(await isPrintableInSignedPdf(signer.role))) {
    throw new NdaError(
      `The role "${signer.role}" for ${signer.name} can't be printed on the signed PDF yet. Enter it in Latin letters.`
    );
  }
}

export async function assertReadyToSend(nda: INda): Promise<void> {
  if (nda.signers.length === 0) throw new NdaError("Add at least one signer before sending");

  const emails = new Set<string>();
  for (const signer of nda.signers) {
    if (!signer.name.trim()) throw new NdaError("Every signer needs a name");
    if (!isValidNdaEmail(signer.email)) {
      throw new NdaError(`Add a valid email address for ${signer.name}`);
    }
    if (emails.has(signer.email)) {
      throw new NdaError("Each signer needs a different email address");
    }
    emails.add(signer.email);

    const hasSignature = nda.fields.some(
      (field) => field.signerId === signer.id && field.type === "signature"
    );
    if (!hasSignature) throw new NdaError(`Place a signature field for ${signer.name}`);
    await assertSignerPrintable(signer);
  }

  if (nda.expiresAt && nda.expiresAt.getTime() <= Date.now()) {
    throw new NdaError("Expiry date must be in the future");
  }
}

/**
 * Signers who should be emailed now. Without signing order that is everyone
 * still waiting; with it, only the lowest unsigned routing position.
 */
export function signersDueForRequest(nda: Pick<INda, "signers" | "signingOrderEnabled">): INdaSigner[] {
  const unsigned = nda.signers.filter((signer) => signer.status !== "signed");
  if (unsigned.length === 0) return [];
  if (!nda.signingOrderEnabled) return unsigned.filter((signer) => signer.status === "pending");

  const currentOrder = Math.min(...unsigned.map((signer) => signer.order));
  return unsigned.filter((signer) => signer.order === currentOrder && signer.status === "pending");
}

/**
 * Moves a draft to "sent" and issues a signing token to every signer, in one
 * write conditional on the draft being exactly as checked: a double-clicked
 * Send issues tokens once, and an edit that lands first makes this a 409.
 */
export async function markNdaSent(input: {
  nda: INda;
  actor: NdaActor;
  revision?: unknown;
  context?: NdaRequestContext;
}): Promise<{ nda: INda; tokens: Map<string, string> }> {
  const { nda, actor } = input;
  const alreadySent = "This NDA has already been sent";
  if (nda.status !== "draft") throw new NdaError(alreadySent, 409);
  assertDraftRevision(nda, input.revision);
  await assertReadyToSend(nda);

  const tokens = new Map<string, string>();
  const now = new Date();
  const set: Record<string, unknown> = { status: "sent", sentAt: now, lastActivityAt: now };
  const arrayFilters: Record<string, unknown>[] = [];
  nda.signers.forEach((signer, index) => {
    const issued = createSigningToken();
    set[`signers.$[s${index}].tokenHash`] = issued.tokenHash;
    set[`signers.$[s${index}].tokenEncrypted`] = issued.tokenEncrypted;
    arrayFilters.push({ [`s${index}.id`]: signer.id });
    tokens.set(signer.id, issued.token);
  });

  const sent = await Nda.findOneAndUpdate(
    draftAsRead(nda),
    { $set: set, $inc: { revision: 1 } },
    { arrayFilters, returnDocument: "after" }
  );
  if (!sent) throw await draftConflict(nda, alreadySent);

  await recordNdaEvent({ nda: sent, type: "sent", ...userEvent(actor), context: input.context });
  return { nda: sent, tokens };
}

type DeliverySigner = Pick<INdaSigner, "id" | "name" | "email" | "tokenHash">;

/**
 * Atomically takes a pending signer's first email, so two dispatches racing
 * (two signers finishing together, a correction during a signature) cannot
 * both send it. Bound to the signer's current link: a claim made from a
 * snapshot taken before a correction matches nothing.
 */
export async function claimSignerDelivery(
  nda: Pick<INda, "_id">,
  signer: DeliverySigner,
  claimedAt: Date
): Promise<boolean> {
  const result = await Nda.updateOne(
    {
      _id: nda._id,
      status: "sent",
      signers: { $elemMatch: { id: signer.id, status: "pending", tokenHash: signer.tokenHash } },
    },
    {
      $set: {
        "signers.$.status": "sent",
        "signers.$.sentAt": claimedAt,
        "signers.$.emailError": null,
        lastActivityAt: claimedAt,
      },
    }
  );
  return result.modifiedCount === 1;
}

/**
 * Records how a delivery went. When a claimed first email fails the signer goes
 * back to "pending" with the error, so the dashboard offers a resend and the
 * next dispatch retries; a signer who opened a copied link meanwhile keeps
 * their status and only gets the error.
 */
export async function recordSignerDelivery(input: {
  nda: Pick<INda, "_id" | "organizationId">;
  signer: DeliverySigner;
  claimedAt?: Date | null;
  error?: string | null;
}): Promise<void> {
  const { nda, signer } = input;
  const metadata = { signerName: signer.name, signerEmail: signer.email };
  if (!input.error) {
    await recordNdaEvent({ nda, type: "sent", actorType: "system", signerId: signer.id, metadata });
    return;
  }

  const emailError = input.error.slice(0, 500);
  const current = { id: signer.id, tokenHash: signer.tokenHash };
  const released = input.claimedAt
    ? await Nda.updateOne(
        { _id: nda._id, signers: { $elemMatch: { ...current, status: "sent", sentAt: input.claimedAt } } },
        { $set: { "signers.$.status": "pending", "signers.$.sentAt": null, "signers.$.emailError": emailError } }
      )
    : null;
  if (!released?.modifiedCount) {
    await Nda.updateOne(
      { _id: nda._id, signers: { $elemMatch: current } },
      { $set: { "signers.$.emailError": emailError } }
    );
  }
  await recordNdaEvent({ nda, type: "email_failed", actorType: "system", signerId: signer.id, metadata });
}

/* ------------------------------------------------------------------ */
/* Lifecycle: void, archive, delete                                     */
/* ------------------------------------------------------------------ */

export async function voidNda(input: {
  nda: INda;
  actor: NdaActor;
  reason: unknown;
  context?: NdaRequestContext;
}): Promise<INda> {
  const reason = text(input.reason, 1000);
  const now = new Date();
  const updated = await Nda.findOneAndUpdate(
    // Once every party has signed the NDA is complete, even if completion has
    // not been recorded yet, so it can no longer be voided.
    { _id: input.nda._id, status: "sent", signers: { $elemMatch: { status: { $ne: "signed" } } } },
    { $set: { status: "voided", voidedAt: now, voidReason: reason || null, lastActivityAt: now } },
    { returnDocument: "after" }
  );
  if (!updated) throw new NdaError("Only NDAs that are out for signature can be voided", 409);

  await recordNdaEvent({
    nda: updated,
    type: "voided",
    ...userEvent(input.actor),
    context: input.context,
    metadata: reason ? { reason } : {},
  });
  return updated;
}

export async function deleteOrArchiveNda(nda: INda): Promise<"deleted" | "archived"> {
  if (nda.status === "sent") {
    throw new NdaError("Void this NDA before removing it", 409);
  }

  if (nda.status === "draft") {
    // Conditional, so a Send that lands first is never erased.
    const removed = await Nda.deleteOne({ _id: nda._id, organizationId: nda.organizationId, status: "draft" });
    if (removed.deletedCount === 0) {
      const current = await Nda.exists({ _id: nda._id, organizationId: nda.organizationId });
      if (!current) throw new NdaError("NDA not found", 404);
      throw new NdaError("This NDA was sent before it could be deleted. Void it before removing it.", 409);
    }
    await NdaEvent.deleteMany({ ndaId: nda._id });
    void releaseOriginal(nda.organizationId, nda.document.key, nda._id).catch(() => undefined);
    return "deleted";
  }

  // Anything that reached a signer is a record: hide it, never destroy it.
  await Nda.updateOne({ _id: nda._id }, { $set: { archivedAt: new Date() } });
  return "archived";
}

export async function restoreNda(nda: INda): Promise<void> {
  await Nda.updateOne({ _id: nda._id }, { $set: { archivedAt: null } });
}

/* ------------------------------------------------------------------ */
/* Queries                                                              */
/* ------------------------------------------------------------------ */

export async function findOrganizationNda(
  organizationId: Types.ObjectId,
  id: string
): Promise<INda> {
  if (!mongoose.Types.ObjectId.isValid(id)) throw new NdaError("NDA not found", 404);
  const nda = await Nda.findOne({ _id: id, organizationId });
  if (!nda) throw new NdaError("NDA not found", 404);
  return nda;
}

export interface ListNdasInput {
  organizationId: Types.ObjectId;
  status?: string;
  search?: string;
  customerId?: string;
  page?: number;
  limit?: number;
}

export async function listNdas(input: ListNdasInput) {
  const limit = Math.min(100, Math.max(1, Math.floor(input.limit ?? 25)));
  const page = Math.max(1, Math.floor(input.page ?? 1));

  const base: Record<string, unknown> = { organizationId: input.organizationId };
  if (input.customerId && mongoose.Types.ObjectId.isValid(input.customerId)) {
    base.customerId = new mongoose.Types.ObjectId(input.customerId);
  }

  const search = text(input.search, 120);
  if (search) {
    const pattern = new RegExp(escapeRegex(search), "i");
    base.$or = [
      { title: pattern },
      { reference: pattern },
      { counterpartyName: pattern },
      { "signers.name": pattern },
      { "signers.email": pattern },
    ];
  }

  const query: Record<string, unknown> = { ...base };
  if (input.status === "archived") {
    query.archivedAt = { $ne: null };
  } else {
    query.archivedAt = null;
    if (input.status && (NDA_STATUSES as readonly string[]).includes(input.status)) {
      query.status = input.status;
    }
  }

  const [ndas, total, statusCounts, archived] = await Promise.all([
    Nda.find(query)
      .sort({ lastActivityAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Nda.countDocuments(query),
    Nda.aggregate<{ _id: NdaStatus; count: number }>([
      { $match: { ...base, archivedAt: null } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    Nda.countDocuments({ ...base, archivedAt: { $ne: null } }),
  ]);

  const counts: Record<string, number> = { all: 0, archived };
  for (const status of NDA_STATUSES) counts[status] = 0;
  for (const row of statusCounts) {
    counts[row._id] = row.count;
    counts.all = (counts.all ?? 0) + row.count;
  }

  return {
    ndas: ndas.map((nda) => serializeNdaSummary(nda as unknown as INda)),
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    counts,
  };
}

/* ------------------------------------------------------------------ */
/* Serialization                                                        */
/* ------------------------------------------------------------------ */

function iso(value: Date | null | undefined): string | null {
  return value ? new Date(value).toISOString() : null;
}

function serializeSigner(signer: INdaSigner) {
  return {
    id: signer.id,
    name: signer.name,
    email: signer.email,
    company: signer.company,
    title: signer.title,
    role: signer.role,
    order: signer.order,
    status: signer.status,
    sentAt: iso(signer.sentAt),
    viewedAt: iso(signer.viewedAt),
    consentAcceptedAt: iso(signer.consentAcceptedAt),
    signedAt: iso(signer.signedAt),
    declinedAt: iso(signer.declinedAt),
    declineReason: signer.declineReason,
    signatureKind: signer.signature?.kind ?? null,
    signedIp: signer.signedIp,
    lastReminderAt: iso(signer.lastReminderAt),
    reminderCount: signer.reminderCount,
    emailError: signer.emailError,
  };
}

export function serializeNdaSummary(nda: INda) {
  return {
    _id: String(nda._id),
    reference: nda.reference,
    title: nda.title,
    kind: nda.kind,
    source: nda.source,
    status: nda.status,
    counterpartyName: nda.counterpartyName,
    customerId: nda.customerId ? String(nda.customerId) : null,
    createdByUserId: nda.createdByUserId,
    createdByName: nda.createdByName,
    signers: nda.signers.map((signer) => ({
      id: signer.id,
      name: signer.name,
      email: signer.email,
      role: signer.role,
      order: signer.order,
      status: signer.status,
    })),
    signerCount: nda.signers.length,
    signedCount: nda.signers.filter((signer) => signer.status === "signed").length,
    pageCount: nda.document.pageCount,
    expiresAt: iso(nda.expiresAt),
    sentAt: iso(nda.sentAt),
    completedAt: iso(nda.completedAt),
    archivedAt: iso(nda.archivedAt),
    lastActivityAt: iso(nda.lastActivityAt),
    createdAt: iso(nda.createdAt),
    updatedAt: iso(nda.updatedAt),
  };
}

export function serializeNdaEvent(event: INdaEvent) {
  return {
    _id: String(event._id),
    type: event.type,
    actorType: event.actorType,
    actorName: event.actorName,
    actorEmail: event.actorEmail,
    signerId: event.signerId,
    ip: event.ip,
    description: describeNdaEvent(event),
    createdAt: iso(event.createdAt),
  };
}

export async function serializeNdaDetail(nda: INda) {
  const events = await NdaEvent.find({ ndaId: nda._id }).sort({ createdAt: 1, _id: 1 }).lean();
  return {
    ...serializeNdaSummary(nda),
    // Send back with PATCH and send so a stale editor gets a 409 instead of overwriting.
    revision: nda.revision ?? 0,
    createdByEmail: nda.createdByEmail,
    message: nda.message,
    signingOrderEnabled: nda.signingOrderEnabled,
    reminderIntervalDays: nda.reminderIntervalDays,
    templateId: nda.templateId,
    templateData: nda.templateData,
    document: {
      originalName: nda.document.originalName,
      size: nda.document.size,
      sha256: nda.document.sha256,
      pageCount: nda.document.pageCount,
    },
    signedDocument: nda.signedDocument
      ? {
          size: nda.signedDocument.size,
          sha256: nda.signedDocument.sha256,
          generatedAt: iso(nda.signedDocument.generatedAt),
        }
      : null,
    signers: nda.signers.map(serializeSigner),
    fields: nda.fields.map((field) => ({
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
      value: field.value,
    })),
    declinedAt: iso(nda.declinedAt),
    voidedAt: iso(nda.voidedAt),
    voidReason: nda.voidReason,
    expiredAt: iso(nda.expiredAt),
    events: events.map((event) => serializeNdaEvent(event as unknown as INdaEvent)),
  };
}
