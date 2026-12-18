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
import { inspectPdf } from "./nda-signed-pdf.service";
import { getBuiltinNdaTemplate } from "./nda-templates";
import {
  copyObject,
  createUploadKey,
  deleteObject,
  getObjectBuffer,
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
}): Promise<void> {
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
  templateId: unknown
): Promise<ResolvedNdaTemplate> {
  const id = text(templateId, 64);
  const builtin = getBuiltinNdaTemplate(id);
  if (builtin) {
    return { id: builtin.id, name: builtin.name, kind: builtin.kind, content: builtin.content };
  }
  if (!mongoose.Types.ObjectId.isValid(id)) throw new NdaError("Template not found", 404);

  const template = await NdaTemplate.findOne({ _id: id, organizationId, archivedAt: null }).lean();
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
  const parties: NdaPartyKey[] = ["partyA", "partyB"];
  const signerIdByParty = new Map<NdaPartyKey, string>();

  const signers = parties.map((party, index) => {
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

  let draft: Partial<INda>;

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
    const key = ndaStorageKey(organization._id, "documents", pdfFileName(title));
    await putObjectBuffer({ key, body: generated.buffer, contentType: "application/pdf" });

    draft = {
      reference,
      title,
      kind: template.kind,
      source,
      templateId: template.id,
      templateData: data,
      counterpartyName: text(body.counterpartyName, 200) || data.partyB.name,
      document: {
        key,
        originalName: pdfFileName(title),
        size: generated.buffer.length,
        sha256: sha256(generated.buffer),
        pageCount: generated.pageCount,
      },
      ...signersAndFieldsFromTemplate({ kind: template.kind, data, generated: generated.fields }),
    };
  } else {
    const file = (body.file ?? {}) as Record<string, unknown>;
    const key = text(file.key, 600);
    if (!key || !keyBelongsToPrefix(key, [NDA_STORAGE_SCOPE, String(organization._id), "uploads"])) {
      throw new NdaError("Upload the PDF before creating the NDA");
    }

    let buffer: Buffer;
    try {
      buffer = await getObjectBuffer(key);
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
      document: { key, originalName, size: buffer.length, sha256: sha256(buffer), pageCount },
      signers,
      fields: [],
    };
  }

  const nda = await Nda.create({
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

  await recordNdaEvent({ nda, type: "created", ...userEvent(actor), context: input.context });
  return nda;
}

export async function updateNdaDraft(input: {
  nda: INda;
  body: Record<string, unknown>;
}): Promise<INda> {
  const { nda, body } = input;
  if (nda.status !== "draft") {
    throw new NdaError("Only drafts can be edited. Void this NDA and create a new one to change it.", 409);
  }

  if (body.title !== undefined) {
    const title = text(body.title, 200);
    if (!title) throw new NdaError("Title is required");
    nda.title = title;
  }
  if (body.message !== undefined) nda.message = text(body.message, 2000);
  if (body.counterpartyName !== undefined) nda.counterpartyName = text(body.counterpartyName, 200);
  if (body.customerId !== undefined) {
    nda.customerId = await resolveCustomerId(nda.organizationId, body.customerId);
  }
  if (body.expiresAt !== undefined) nda.expiresAt = parseExpiry(body.expiresAt);
  if (body.reminderIntervalDays !== undefined) {
    nda.reminderIntervalDays = parseReminderInterval(body.reminderIntervalDays);
  }
  if (body.signingOrderEnabled !== undefined) {
    nda.signingOrderEnabled = body.signingOrderEnabled === true;
  }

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
    const previousKey = nda.document.key;
    const key = ndaStorageKey(nda.organizationId, "documents", pdfFileName(nda.title));
    await putObjectBuffer({ key, body: generated.buffer, contentType: "application/pdf" });

    const rebuilt = signersAndFieldsFromTemplate({
      kind: template.kind,
      data,
      generated: generated.fields,
      previousSigners: nda.signers,
    });
    nda.templateId = template.id;
    nda.templateData = data;
    nda.kind = template.kind;
    nda.document = {
      key,
      originalName: pdfFileName(nda.title),
      size: generated.buffer.length,
      sha256: sha256(generated.buffer),
      pageCount: generated.pageCount,
    };
    nda.signers = rebuilt.signers;
    nda.fields = rebuilt.fields;
    if (body.counterpartyName === undefined) nda.counterpartyName = data.partyB.name;
    nda.markModified("templateData");
    void deleteObject(previousKey).catch(() => undefined);
  } else {
    if (body.signers !== undefined) {
      nda.signers = normalizeSigners(body.signers);
      // Drop fields that pointed at a removed signer.
      const signerIds = new Set(nda.signers.map((signer) => signer.id));
      nda.fields = nda.fields.filter((field) => signerIds.has(field.signerId));
    }
    if (body.fields !== undefined) {
      nda.fields = normalizeFields(body.fields, nda.signers, nda.document.pageCount);
    }
  }

  nda.lastActivityAt = new Date();
  await nda.save();
  return nda;
}

export async function duplicateNda(input: {
  nda: INda;
  actor: NdaActor;
  context?: NdaRequestContext;
}): Promise<INda> {
  const { nda, actor } = input;
  const key = ndaStorageKey(nda.organizationId, "documents", nda.document.originalName);
  await copyObject({ sourceKey: nda.document.key, destinationKey: key, contentType: "application/pdf" });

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

  const copy = await Nda.create({
    organizationId: nda.organizationId,
    createdByUserId: actor.id,
    createdByName: actor.name,
    createdByEmail: actor.email,
    reference: await nextNdaReference(nda.organizationId),
    title: `${nda.title} (Copy)`.slice(0, 200),
    kind: nda.kind,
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
    document: { ...nda.document, key },
    signers,
    fields: nda.fields.map((field) => ({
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
    })),
  });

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

export function assertReadyToSend(nda: INda): void {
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

/** Moves a draft to "sent" and issues a signing token to every signer. */
export async function markNdaSent(input: {
  nda: INda;
  actor: NdaActor;
  context?: NdaRequestContext;
}): Promise<{ nda: INda; tokens: Map<string, string> }> {
  const { nda, actor } = input;
  if (nda.status !== "draft") throw new NdaError("This NDA has already been sent", 409);
  assertReadyToSend(nda);

  const tokens = new Map<string, string>();
  const now = new Date();
  for (const signer of nda.signers) {
    const issued = createSigningToken();
    signer.tokenHash = issued.tokenHash;
    signer.tokenEncrypted = issued.tokenEncrypted;
    tokens.set(signer.id, issued.token);
  }
  nda.status = "sent";
  nda.sentAt = now;
  nda.lastActivityAt = now;
  await nda.save();

  await recordNdaEvent({ nda, type: "sent", ...userEvent(actor), context: input.context });
  return { nda, tokens };
}

/** Marks a signer as emailed (or records why the email failed). */
export async function recordSignerDelivery(input: {
  nda: Pick<INda, "_id" | "organizationId">;
  signer: Pick<INdaSigner, "id" | "name" | "email">;
  error?: string | null;
}): Promise<void> {
  const now = new Date();
  if (input.error) {
    await Nda.updateOne(
      { _id: input.nda._id, "signers.id": input.signer.id },
      { $set: { "signers.$.emailError": input.error.slice(0, 500) } }
    );
    await recordNdaEvent({
      nda: input.nda,
      type: "email_failed",
      actorType: "system",
      signerId: input.signer.id,
      metadata: { signerName: input.signer.name, signerEmail: input.signer.email },
    });
    return;
  }

  // Only a signer who has not acted yet moves to "sent"; a resend to someone
  // who already viewed the document must not rewind their status.
  await Nda.updateOne(
    { _id: input.nda._id, signers: { $elemMatch: { id: input.signer.id, status: "pending" } } },
    {
      $set: {
        "signers.$.status": "sent",
        "signers.$.sentAt": now,
        "signers.$.emailError": null,
        lastActivityAt: now,
      },
    }
  );
  await Nda.updateOne(
    { _id: input.nda._id, "signers.id": input.signer.id },
    { $set: { "signers.$.emailError": null } }
  );
  await recordNdaEvent({
    nda: input.nda,
    type: "sent",
    actorType: "system",
    signerId: input.signer.id,
    metadata: { signerName: input.signer.name, signerEmail: input.signer.email },
  });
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
    { _id: input.nda._id, status: "sent" },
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
    await Nda.deleteOne({ _id: nda._id });
    await NdaEvent.deleteMany({ ndaId: nda._id });
    void deleteObject(nda.document.key).catch(() => undefined);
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
