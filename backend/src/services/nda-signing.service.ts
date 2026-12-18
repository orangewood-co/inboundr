import crypto from "node:crypto";
import type { Types } from "mongoose";
import { NdaEvent } from "../models/nda-event.model";
import {
  Nda,
  NDA_SIGNATURE_KINDS,
  type INda,
  type INdaSigner,
  type NdaSignatureKind,
} from "../models/nda.model";
import { Organization } from "../models/organization.model";
import {
  ndaDashboardUrl,
  sendNdaCompletedEmails,
  sendNdaSignatureRequestEmail,
  sendNdaStatusEmail,
} from "./nda-email.service";
import type { BuildSignedNdaPdfInput } from "./nda-pdf.types";
import { buildSignedNdaPdf } from "./nda-signed-pdf.service";
import {
  NdaError,
  createSigningToken,
  describeNdaEvent,
  hashSigningToken,
  isValidNdaEmail,
  markNdaSent,
  ndaSignatureStorageKey,
  ndaSignedStorageKey,
  normalizeNdaEmail,
  recordNdaEvent,
  recordSignerDelivery,
  signersDueForRequest,
  signingUrlForSigner,
  type NdaActor,
  type NdaRequestContext,
} from "./nda.service";
import { createNotificationForRecipient } from "./notification.service";
import {
  deleteObject,
  getObjectBuffer,
  putObjectBuffer,
  resolvePublicImageUrl,
} from "./storage.service";
import { decryptSecret } from "../lib/crypto";

const TOKEN_RE = /^[A-Za-z0-9_-]{40,64}$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_SIGNATURE_BYTES = 512 * 1024;
const MAX_SIGNATURE_DIMENSION = 2048;
const MANUAL_REMINDER_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_AUTOMATIC_REMINDERS = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

const OPEN_SIGNER_STATUSES = ["pending", "sent", "viewed"] as const;

export type NdaSigningState =
  | "ready"
  | "waiting"
  | "signed"
  | "completed"
  | "declined"
  | "voided"
  | "expired";

async function organizationName(organizationId: Types.ObjectId): Promise<string> {
  const organization = await Organization.findById(organizationId).select("name").lean();
  return organization?.name?.trim() || "Inboundr";
}

async function notifySender(
  nda: INda,
  notification: { type: string; title: string; body?: string }
): Promise<void> {
  try {
    await createNotificationForRecipient({
      organizationId: nda.organizationId,
      recipientUserId: nda.createdByUserId,
      type: notification.type,
      title: notification.title,
      body: notification.body ?? null,
      actionUrl: `/ndas/${String(nda._id)}`,
      entityType: "nda",
      entityId: String(nda._id),
    });
  } catch (err) {
    // The creator may have left the organization; the audit trail still has it.
    console.warn(`Could not notify the sender of ${nda.reference}:`, err);
  }
}

function tokenForSigner(signer: INdaSigner, tokens?: Map<string, string>): string | null {
  const known = tokens?.get(signer.id);
  if (known) return known;
  if (!signer.tokenEncrypted) return null;
  try {
    return decryptSecret(signer.tokenEncrypted);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Routing                                                              */
/* ------------------------------------------------------------------ */

/** With signing order on, only the lowest unsigned position may act. */
export function isSignerTurn(nda: Pick<INda, "signers" | "signingOrderEnabled">, signer: INdaSigner): boolean {
  if (!nda.signingOrderEnabled) return true;
  const unsigned = nda.signers.filter((candidate) => candidate.status !== "signed");
  if (unsigned.length === 0) return false;
  return signer.order === Math.min(...unsigned.map((candidate) => candidate.order));
}

export function signingState(nda: INda, signer: INdaSigner): NdaSigningState {
  if (nda.status === "completed") return "completed";
  if (nda.status === "voided") return "voided";
  if (nda.status === "declined") return "declined";
  if (nda.status === "expired") return "expired";
  if (signer.status === "signed") return "signed";
  return isSignerTurn(nda, signer) ? "ready" : "waiting";
}

/* ------------------------------------------------------------------ */
/* Sending and reminders                                                */
/* ------------------------------------------------------------------ */

export interface NdaDeliveryResult {
  sent: string[];
  failed: Array<{ signerId: string; name: string; error: string }>;
}

/** Emails every signer whose turn it is and who has not been emailed yet. */
export async function dispatchSignatureRequests(
  nda: INda,
  tokens?: Map<string, string>
): Promise<NdaDeliveryResult> {
  const result: NdaDeliveryResult = { sent: [], failed: [] };
  const due = signersDueForRequest(nda);
  if (due.length === 0) return result;

  const orgName = await organizationName(nda.organizationId);
  await Promise.all(
    due.map(async (signer) => {
      const token = tokenForSigner(signer, tokens);
      try {
        if (!token) throw new Error("Signing link is unavailable");
        await sendNdaSignatureRequestEmail({ nda, signer, token, organizationName: orgName });
        await recordSignerDelivery({ nda, signer });
        result.sent.push(signer.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Email could not be sent";
        console.error(`Failed to email NDA ${nda.reference} to a signer:`, err);
        await recordSignerDelivery({ nda, signer, error: message }).catch(() => undefined);
        result.failed.push({ signerId: signer.id, name: signer.name, error: message });
      }
    })
  );
  return result;
}

export async function sendNda(input: {
  nda: INda;
  actor: NdaActor;
  context?: NdaRequestContext;
}): Promise<{ nda: INda; delivery: NdaDeliveryResult }> {
  const { nda, tokens } = await markNdaSent(input);
  const delivery = await dispatchSignatureRequests(nda, tokens);
  const fresh = (await Nda.findById(nda._id)) ?? nda;
  return { nda: fresh, delivery };
}

/** Atomically takes the right to remind a signer so parallel sweeps cannot double-send. */
async function claimReminder(nda: INda, signer: INdaSigner, now: Date): Promise<boolean> {
  const result = await Nda.updateOne(
    {
      _id: nda._id,
      status: "sent",
      signers: {
        $elemMatch: {
          id: signer.id,
          status: { $in: OPEN_SIGNER_STATUSES },
          lastReminderAt: signer.lastReminderAt,
        },
      },
    },
    {
      $set: { "signers.$.lastReminderAt": now },
      $inc: { "signers.$.reminderCount": 1 },
    }
  );
  return result.modifiedCount === 1;
}

async function remindSigner(input: {
  nda: INda;
  signer: INdaSigner;
  organizationName: string;
  actor?: NdaActor;
  context?: NdaRequestContext;
}): Promise<boolean> {
  const { nda, signer } = input;
  const token = tokenForSigner(signer);
  if (!token) return false;
  if (!(await claimReminder(nda, signer, new Date()))) return false;

  try {
    await sendNdaSignatureRequestEmail({
      nda,
      signer,
      token,
      organizationName: input.organizationName,
      isReminder: true,
    });
  } catch (err) {
    console.error(`Failed to send NDA reminder for ${nda.reference}:`, err);
    await recordSignerDelivery({
      nda,
      signer,
      error: err instanceof Error ? err.message : "Email could not be sent",
    }).catch(() => undefined);
    return false;
  }

  // A reminder doubles as the first delivery for a signer whose original
  // email failed.
  if (signer.status === "pending") {
    await Nda.updateOne(
      { _id: nda._id, signers: { $elemMatch: { id: signer.id, status: "pending" } } },
      { $set: { "signers.$.status": "sent", "signers.$.sentAt": new Date(), "signers.$.emailError": null } }
    );
  }
  await recordNdaEvent({
    nda,
    type: "reminder_sent",
    actorType: input.actor ? "user" : "system",
    actorUserId: input.actor?.id ?? null,
    actorName: input.actor?.name ?? "",
    actorEmail: input.actor?.email ?? "",
    signerId: signer.id,
    context: input.context,
    metadata: { signerName: signer.name, signerEmail: signer.email },
  });
  return true;
}

export async function sendNdaReminders(input: {
  nda: INda;
  actor: NdaActor;
  signerId?: string | null;
  context?: NdaRequestContext;
}): Promise<{ reminded: number }> {
  const { nda } = input;
  if (nda.status !== "sent") {
    throw new NdaError("Reminders can only be sent while an NDA is out for signature", 409);
  }

  const waiting = nda.signers.filter(
    (signer) =>
      (OPEN_SIGNER_STATUSES as readonly string[]).includes(signer.status) &&
      isSignerTurn(nda, signer) &&
      (!input.signerId || signer.id === input.signerId)
  );
  if (waiting.length === 0) throw new NdaError("No one is waiting to sign right now", 409);

  const now = Date.now();
  const eligible = waiting.filter(
    (signer) =>
      !signer.lastReminderAt ||
      now - new Date(signer.lastReminderAt).getTime() >= MANUAL_REMINDER_COOLDOWN_MS
  );
  if (eligible.length === 0) {
    throw new NdaError("A reminder was sent a few minutes ago. Please wait before sending another.", 429);
  }

  const orgName = await organizationName(nda.organizationId);
  const results = await Promise.all(
    eligible.map((signer) =>
      remindSigner({
        nda,
        signer,
        organizationName: orgName,
        actor: input.actor,
        context: input.context,
      })
    )
  );
  const reminded = results.filter(Boolean).length;
  if (reminded === 0) throw new NdaError("The reminder email could not be sent", 502);

  await Nda.updateOne({ _id: nda._id }, { $set: { lastActivityAt: new Date() } });
  return { reminded };
}

/**
 * Fixes a signer's name or email after sending. The old link stops working
 * and a new request goes out if it is that signer's turn.
 */
export async function correctSentSigner(input: {
  nda: INda;
  signerId: string;
  body: Record<string, unknown>;
  actor: NdaActor;
  context: NdaRequestContext;
}): Promise<{ nda: INda; delivery: NdaDeliveryResult }> {
  const { nda, body, actor } = input;
  if (nda.status !== "sent") {
    throw new NdaError("Signers can only be corrected while an NDA is out for signature", 409);
  }
  const signer = nda.signers.find((candidate) => candidate.id === input.signerId);
  if (!signer) throw new NdaError("Signer not found", 404);
  if (signer.status === "signed" || signer.status === "declined") {
    throw new NdaError("This signer has already responded", 409);
  }

  const name = String(body.name ?? signer.name).trim().slice(0, 160);
  const email = body.email === undefined ? signer.email : normalizeNdaEmail(body.email);
  if (!name) throw new NdaError("Signer name is required");
  if (!isValidNdaEmail(email)) throw new NdaError("Signer email is invalid");
  if (nda.signers.some((other) => other.id !== signer.id && other.email === email)) {
    throw new NdaError("Each signer needs a different email address");
  }

  const issued = createSigningToken();
  // Conditional on the signer still being open, so a signature that lands while the
  // sender is typing the correction is never rolled back to "pending".
  const updated = await Nda.findOneAndUpdate(
    {
      _id: nda._id,
      status: "sent",
      signers: { $elemMatch: { id: signer.id, status: { $in: OPEN_SIGNER_STATUSES } } },
    },
    {
      $set: {
        "signers.$[signer].name": name,
        "signers.$[signer].email": email,
        "signers.$[signer].tokenHash": issued.tokenHash,
        "signers.$[signer].tokenEncrypted": issued.tokenEncrypted,
        "signers.$[signer].status": "pending",
        "signers.$[signer].sentAt": null,
        "signers.$[signer].viewedAt": null,
        "signers.$[signer].consentAcceptedAt": null,
        "signers.$[signer].lastReminderAt": null,
        "signers.$[signer].reminderCount": 0,
        "signers.$[signer].emailError": null,
        lastActivityAt: new Date(),
      },
    },
    { arrayFilters: [{ "signer.id": signer.id }], returnDocument: "after" }
  );
  if (!updated) throw new NdaError("This signer has already responded", 409);

  await recordNdaEvent({
    nda: updated,
    type: "signer_updated",
    actorType: "user",
    actorUserId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    signerId: signer.id,
    context: input.context,
    metadata: {
      signerName: name,
      previousName: signer.name,
      previousEmail: signer.email,
      email,
    },
  });

  const delivery = await dispatchSignatureRequests(updated, new Map([[signer.id, issued.token]]));
  const fresh = (await Nda.findById(nda._id)) ?? updated;
  return { nda: fresh, delivery };
}

/* ------------------------------------------------------------------ */
/* Signed PDF                                                           */
/* ------------------------------------------------------------------ */

async function signedPdfInput(nda: INda, mode: "final" | "preview"): Promise<BuildSignedNdaPdfInput> {
  const [original, events, orgName] = await Promise.all([
    getObjectBuffer(nda.document.key),
    mode === "final" ? NdaEvent.find({ ndaId: nda._id }).sort({ createdAt: 1, _id: 1 }).lean() : [],
    organizationName(nda.organizationId),
  ]);

  const loadImage = async (key: string | undefined): Promise<Buffer | null> => {
    if (!key) return null;
    try {
      return await getObjectBuffer(key);
    } catch (err) {
      console.error(`Missing signature image for ${nda.reference}:`, err);
      return null;
    }
  };

  const signers = await Promise.all(
    nda.signers.map(async (signer) => {
      const signed = signer.status === "signed";
      return {
        id: signer.id,
        name: signer.name,
        email: signer.email,
        company: signer.company,
        title: signer.title,
        role: signer.role,
        signatureImage: signed ? await loadImage(signer.signature?.key) : null,
        initialsImage: signed ? await loadImage(signer.initials?.key) : null,
        signatureKind: signer.signature?.kind ?? null,
        sentAt: signer.sentAt,
        viewedAt: signer.viewedAt,
        consentAcceptedAt: signer.consentAcceptedAt,
        signedAt: signer.signedAt,
        signedIp: signer.signedIp,
        signedUserAgent: signer.signedUserAgent,
      };
    })
  );

  return {
    original,
    mode,
    reference: nda.reference,
    title: nda.title,
    organizationName: orgName,
    senderName: nda.createdByName,
    senderEmail: nda.createdByEmail,
    originalSha256: nda.document.sha256,
    createdAt: nda.createdAt,
    sentAt: nda.sentAt,
    completedAt: nda.completedAt,
    signers,
    fields: nda.fields.map((field) => ({
      signerId: field.signerId,
      type: field.type,
      page: field.page,
      x: field.x,
      y: field.y,
      width: field.width,
      height: field.height,
      value: field.value,
    })),
    events: events.map((event) => ({
      description: describeNdaEvent(event),
      actorName: event.actorName,
      actorEmail: event.actorEmail,
      ip: event.ip,
      createdAt: event.createdAt,
    })),
  };
}

/**
 * Returns the fully signed PDF, generating and storing it on first use. Safe
 * to call repeatedly: a completed NDA whose PDF step failed heals itself the
 * next time anyone asks for the document.
 */
export async function ensureSignedDocument(nda: INda): Promise<{ key: string; buffer: Buffer }> {
  if (nda.status !== "completed") {
    throw new NdaError("The signed copy is available once everyone has signed", 409);
  }
  if (nda.signedDocument?.key) {
    return { key: nda.signedDocument.key, buffer: await getObjectBuffer(nda.signedDocument.key) };
  }

  const built = await buildSignedNdaPdf(await signedPdfInput(nda, "final"));
  const key = ndaSignedStorageKey(nda.organizationId, `${nda.reference}-signed.pdf`);
  await putObjectBuffer({ key, body: built.buffer, contentType: "application/pdf" });

  const signedDocument = {
    key,
    size: built.buffer.length,
    sha256: crypto.createHash("sha256").update(built.buffer).digest("hex"),
    generatedAt: new Date(),
  };
  const claimed = await Nda.updateOne(
    { _id: nda._id, signedDocument: null },
    { $set: { signedDocument } }
  );
  if (claimed.modifiedCount === 0) {
    // Another request stored its copy first; keep a single canonical file.
    const existing = await Nda.findById(nda._id).select("signedDocument").lean();
    if (existing?.signedDocument?.key && existing.signedDocument.key !== key) {
      void deleteObject(key).catch(() => undefined);
      nda.signedDocument = existing.signedDocument;
      return {
        key: existing.signedDocument.key,
        buffer: await getObjectBuffer(existing.signedDocument.key),
      };
    }
  }

  nda.signedDocument = signedDocument;
  return { key, buffer: built.buffer };
}

/**
 * The document as it stands right now: the certified copy once completed,
 * otherwise the original with any signatures collected so far stamped on.
 */
export async function currentNdaDocument(nda: INda): Promise<Buffer> {
  if (nda.status === "completed") return (await ensureSignedDocument(nda)).buffer;
  if (nda.signers.some((signer) => signer.status === "signed")) {
    return (await buildSignedNdaPdf(await signedPdfInput(nda, "preview"))).buffer;
  }
  return getObjectBuffer(nda.document.key);
}

/* ------------------------------------------------------------------ */
/* Completion, decline, expiry                                          */
/* ------------------------------------------------------------------ */

async function completeNdaIfReady(ndaId: Types.ObjectId): Promise<INda | null> {
  const now = new Date();
  const completed = await Nda.findOneAndUpdate(
    {
      _id: ndaId,
      status: "sent",
      "signers.0": { $exists: true },
      signers: { $not: { $elemMatch: { status: { $ne: "signed" } } } },
    },
    { $set: { status: "completed", completedAt: now, lastActivityAt: now } },
    { returnDocument: "after" }
  );
  if (!completed) return null;

  // Recorded before the PDF is built so the certificate includes it.
  await recordNdaEvent({ nda: completed, type: "completed", actorType: "system" });

  let pdf: Buffer | null = null;
  try {
    pdf = (await ensureSignedDocument(completed)).buffer;
  } catch (err) {
    console.error(`Failed to build the signed PDF for ${completed.reference}:`, err);
  }

  void (async () => {
    const orgName = await organizationName(completed.organizationId);
    await sendNdaCompletedEmails({ nda: completed, organizationName: orgName, pdf });
    await notifySender(completed, {
      type: "nda.completed",
      title: `${completed.title} is fully signed`,
      body: "Every party has signed. The completed copy is ready to download.",
    });
  })().catch((err) => console.error(`Post-completion steps failed for ${completed.reference}:`, err));

  return completed;
}

async function expireNda(nda: INda): Promise<INda | null> {
  const now = new Date();
  const expired = await Nda.findOneAndUpdate(
    { _id: nda._id, status: "sent", expiresAt: { $lte: now } },
    { $set: { status: "expired", expiredAt: now, lastActivityAt: now } },
    { returnDocument: "after" }
  );
  if (!expired) return null;

  await recordNdaEvent({ nda: expired, type: "expired", actorType: "system" });
  void (async () => {
    await notifySender(expired, {
      type: "nda.expired",
      title: `${expired.title} expired`,
      body: "The signing deadline passed before every party signed.",
    });
    await sendNdaStatusEmail({
      nda: expired,
      variant: "expired",
      organizationName: await organizationName(expired.organizationId),
      to: { name: expired.createdByName, email: expired.createdByEmail },
      actionUrl: ndaDashboardUrl(expired),
      actionLabel: "View NDA",
    });
  })().catch((err) => console.error(`Expiry notifications failed for ${expired.reference}:`, err));
  return expired;
}

export async function notifyNdaVoided(nda: INda, actor: NdaActor): Promise<void> {
  const orgName = await organizationName(nda.organizationId);
  const reached = nda.signers.filter((signer) => signer.status !== "pending");
  await Promise.all(
    reached.map((signer) =>
      sendNdaStatusEmail({
        nda,
        variant: "voided",
        organizationName: orgName,
        to: { name: signer.name, email: signer.email },
        actorName: actor.name || orgName,
        reason: nda.voidReason,
      })
    )
  );
}

/* ------------------------------------------------------------------ */
/* Public signing session                                               */
/* ------------------------------------------------------------------ */

export interface NdaSigningSession {
  nda: INda;
  signer: INdaSigner;
}

export async function loadSigningSession(token: string): Promise<NdaSigningSession> {
  const invalid = new NdaError("This signing link is not valid", 404);
  if (!TOKEN_RE.test(token)) throw invalid;

  const tokenHash = hashSigningToken(token);
  const found: INda | null = await Nda.findOne({ "signers.tokenHash": tokenHash });
  if (!found || found.status === "draft") throw invalid;

  let nda = found;
  if (nda.status === "sent" && nda.expiresAt && nda.expiresAt.getTime() <= Date.now()) {
    // Lost the race to another request or the cron: re-read so the caller sees the real status.
    nda = (await expireNda(nda)) ?? (await Nda.findById(nda._id)) ?? nda;
  }

  const signer = nda.signers.find((candidate) => candidate.tokenHash === tokenHash);
  if (!signer) throw invalid;
  return { nda, signer };
}

function assertReady(session: NdaSigningSession): void {
  const state = signingState(session.nda, session.signer);
  if (state === "ready") return;
  const messages: Record<Exclude<NdaSigningState, "ready">, string> = {
    waiting: "It is not your turn to sign yet",
    signed: "You have already signed this document",
    completed: "This document has already been completed",
    declined: "This document was declined and can no longer be signed",
    voided: "This document was voided by the sender",
    expired: "This signing request has expired",
  };
  throw new NdaError(messages[state], 409);
}

export async function recordSigningView(
  session: NdaSigningSession,
  context: NdaRequestContext
): Promise<void> {
  const { nda, signer } = session;
  if (signingState(nda, signer) !== "ready" || signer.status === "viewed") return;

  const now = new Date();
  const result = await Nda.updateOne(
    {
      _id: nda._id,
      status: "sent",
      signers: { $elemMatch: { id: signer.id, status: { $in: ["pending", "sent"] } } },
    },
    {
      $set: {
        "signers.$.status": "viewed",
        "signers.$.viewedAt": now,
        lastActivityAt: now,
      },
    }
  );
  if (result.modifiedCount === 0) return;

  signer.status = "viewed";
  signer.viewedAt = now;
  await recordNdaEvent({
    nda,
    type: "viewed",
    actorType: "signer",
    signerId: signer.id,
    actorName: signer.name,
    actorEmail: signer.email,
    context,
  });
}

export async function acceptSigningConsent(
  session: NdaSigningSession,
  context: NdaRequestContext
): Promise<void> {
  assertReady(session);
  const { nda, signer } = session;
  if (signer.consentAcceptedAt) return;

  const now = new Date();
  const result = await Nda.updateOne(
    { _id: nda._id, signers: { $elemMatch: { id: signer.id, consentAcceptedAt: null } } },
    { $set: { "signers.$.consentAcceptedAt": now } }
  );
  signer.consentAcceptedAt = now;
  if (result.modifiedCount === 0) return;

  await recordNdaEvent({
    nda,
    type: "consent_accepted",
    actorType: "signer",
    signerId: signer.id,
    actorName: signer.name,
    actorEmail: signer.email,
    context,
  });
}

function parseSignatureImage(
  value: unknown,
  label: string
): { buffer: Buffer; kind: NdaSignatureKind } | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const dataUrl = String(raw.dataUrl ?? "");
  if (!dataUrl) return null;

  const prefix = "data:image/png;base64,";
  if (!dataUrl.startsWith(prefix)) throw new NdaError(`${label} must be a PNG image`);
  const buffer = Buffer.from(dataUrl.slice(prefix.length), "base64");
  if (buffer.length > MAX_SIGNATURE_BYTES) throw new NdaError(`${label} image is too large`);
  if (buffer.length < PNG_MAGIC.length || !buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    throw new NdaError(`${label} must be a PNG image`);
  }
  // A few hundred bytes of PNG can declare a canvas of billions of pixels, and stamping
  // decodes every one of them, so the declared size is checked before anything is stored.
  if (buffer.length < 24 || buffer.toString("latin1", 12, 16) !== "IHDR") {
    throw new NdaError(`${label} must be a PNG image`);
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (!width || !height || width > MAX_SIGNATURE_DIMENSION || height > MAX_SIGNATURE_DIMENSION) {
    throw new NdaError(`${label} image is too large`);
  }

  const kind = (NDA_SIGNATURE_KINDS as readonly string[]).includes(String(raw.kind))
    ? (raw.kind as NdaSignatureKind)
    : "drawn";
  return { buffer, kind };
}

function formatSigningDate(now: Date, timezone: unknown): string {
  let timeZone = "UTC";
  const requested = String(timezone ?? "").trim();
  if (requested) {
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: requested });
      timeZone = requested;
    } catch {
      timeZone = "UTC";
    }
  }
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone,
  }).format(now);
}

const FIELD_LABELS: Record<string, string> = {
  name: "Full name",
  company: "Company",
  title: "Title",
  text: "Text",
};

export async function submitNdaSignature(input: {
  session: NdaSigningSession;
  body: Record<string, unknown>;
  context: NdaRequestContext;
}): Promise<INda> {
  const { session, body, context } = input;
  assertReady(session);
  const { nda, signer } = session;

  if (!signer.consentAcceptedAt) {
    if (body.consent !== true) {
      throw new NdaError("Agree to use electronic records and signatures before signing");
    }
    await acceptSigningConsent(session, context);
  }

  const myFields = nda.fields.filter((field) => field.signerId === signer.id);
  const needsSignature = myFields.some((field) => field.type === "signature");
  const needsInitials = myFields.some((field) => field.type === "initials");

  const signature = parseSignatureImage(body.signature, "Signature");
  const initials = parseSignatureImage(body.initials, "Initials");
  if (needsSignature && !signature) throw new NdaError("Add your signature before finishing");
  if (needsInitials && !initials) throw new NdaError("Add your initials before finishing");

  const provided = new Map<string, string>();
  if (Array.isArray(body.fields)) {
    for (const entry of body.fields as Record<string, unknown>[]) {
      const id = String(entry?.id ?? "");
      if (id) provided.set(id, String(entry?.value ?? "").trim().slice(0, 500));
    }
  }

  const now = new Date();
  const signingDate = formatSigningDate(now, body.timezone);
  const profileDefaults: Record<string, string> = {
    name: signer.name,
    company: signer.company,
    title: signer.title,
  };

  const values: Array<{ id: string; value: string | null }> = [];
  for (const field of myFields) {
    if (field.type === "signature" || field.type === "initials") continue;
    if (field.type === "date") {
      // The signing date is always the server's clock, never client input.
      values.push({ id: field.id, value: signingDate });
      continue;
    }
    const value = provided.has(field.id)
      ? provided.get(field.id)!
      : (profileDefaults[field.type] ?? "");
    if (field.required && !value) {
      const label = field.label || FIELD_LABELS[field.type] || "a required field";
      throw new NdaError(`Fill in "${label}" before finishing`);
    }
    values.push({ id: field.id, value: value || null });
  }

  const storeImage = async (image: { buffer: Buffer; kind: NdaSignatureKind } | null, name: string) => {
    if (!image) return null;
    const key = ndaSignatureStorageKey(nda.organizationId, `${nda.reference}-${name}.png`);
    await putObjectBuffer({ key, body: image.buffer, contentType: "image/png" });
    return { key, kind: image.kind };
  };
  const [signatureRef, initialsRef] = await Promise.all([
    storeImage(needsSignature ? signature : null, "signature"),
    storeImage(needsInitials ? initials : null, "initials"),
  ]);

  const set: Record<string, unknown> = {
    "signers.$[signer].status": "signed",
    "signers.$[signer].signedAt": now,
    // Signing implies viewing, even when the view request itself was never recorded.
    "signers.$[signer].viewedAt": signer.viewedAt ?? now,
    "signers.$[signer].signature": signatureRef,
    "signers.$[signer].initials": initialsRef,
    "signers.$[signer].signedIp": context.ip,
    "signers.$[signer].signedUserAgent": context.userAgent,
    lastActivityAt: now,
  };
  const arrayFilters: Record<string, unknown>[] = [{ "signer.id": signer.id }];
  values.forEach((entry, index) => {
    set[`fields.$[f${index}].value`] = entry.value;
    arrayFilters.push({ [`f${index}.id`]: entry.id });
  });

  // One atomic write: either this signer's whole response lands or none of it.
  const result = await Nda.updateOne(
    {
      _id: nda._id,
      status: "sent",
      signers: { $elemMatch: { id: signer.id, status: { $in: OPEN_SIGNER_STATUSES } } },
    },
    { $set: set },
    { arrayFilters }
  );
  if (result.modifiedCount === 0) {
    for (const ref of [signatureRef, initialsRef]) {
      if (ref) void deleteObject(ref.key).catch(() => undefined);
    }
    throw new NdaError("This document can no longer be signed", 409);
  }

  await recordNdaEvent({
    nda,
    type: "signed",
    actorType: "signer",
    signerId: signer.id,
    actorName: signer.name,
    actorEmail: signer.email,
    context,
    metadata: { signatureKind: signatureRef?.kind ?? null },
  });

  // The signature is recorded. Everything below is follow-up work and must
  // never turn a successful signing into an error for the signer.
  try {
    const completed = await completeNdaIfReady(nda._id);
    if (completed) return completed;

    const fresh = await Nda.findById(nda._id);
    if (!fresh) return nda;
    const signedCount = fresh.signers.filter((candidate) => candidate.status === "signed").length;
    void notifySender(fresh, {
      type: "nda.signed",
      title: `${signer.name} signed ${fresh.title}`,
      body: `${signedCount} of ${fresh.signers.length} parties have signed.`,
    });
    void dispatchSignatureRequests(fresh).catch((err) =>
      console.error(`Failed to notify the next signer of ${fresh.reference}:`, err)
    );
    return fresh;
  } catch (err) {
    console.error(`Post-signing steps failed for ${nda.reference}:`, err);
    return (await Nda.findById(nda._id)) ?? nda;
  }
}

export async function declineNdaSigning(input: {
  session: NdaSigningSession;
  reason: unknown;
  context: NdaRequestContext;
}): Promise<INda> {
  assertReady(input.session);
  const { nda, signer } = input.session;
  const reason = String(input.reason ?? "").trim().slice(0, 1000);
  const now = new Date();

  const declined = await Nda.findOneAndUpdate(
    {
      _id: nda._id,
      status: "sent",
      signers: { $elemMatch: { id: signer.id, status: { $in: OPEN_SIGNER_STATUSES } } },
    },
    {
      $set: {
        status: "declined",
        declinedAt: now,
        lastActivityAt: now,
        "signers.$.status": "declined",
        "signers.$.declinedAt": now,
        "signers.$.declineReason": reason || null,
      },
    },
    { returnDocument: "after" }
  );
  if (!declined) throw new NdaError("This document can no longer be declined", 409);

  await recordNdaEvent({
    nda: declined,
    type: "declined",
    actorType: "signer",
    signerId: signer.id,
    actorName: signer.name,
    actorEmail: signer.email,
    context: input.context,
    metadata: reason ? { reason } : {},
  });

  void (async () => {
    const orgName = await organizationName(declined.organizationId);
    await notifySender(declined, {
      type: "nda.declined",
      title: `${signer.name} declined to sign ${declined.title}`,
      body: reason || undefined,
    });
    await sendNdaStatusEmail({
      nda: declined,
      variant: "declined",
      organizationName: orgName,
      to: { name: declined.createdByName, email: declined.createdByEmail },
      actorName: signer.name,
      reason,
      actionUrl: ndaDashboardUrl(declined),
      actionLabel: "View NDA",
    });
    // Parties who already signed should know the agreement will not complete.
    await Promise.all(
      declined.signers
        .filter((other) => other.status === "signed" && other.email !== declined.createdByEmail)
        .map((other) =>
          sendNdaStatusEmail({
            nda: declined,
            variant: "declined",
            organizationName: orgName,
            to: { name: other.name, email: other.email },
            actorName: signer.name,
          })
        )
    );
  })().catch((err) => console.error(`Decline notifications failed for ${declined.reference}:`, err));

  return declined;
}

export async function serializeSigningSession(session: NdaSigningSession) {
  const { nda, signer } = session;
  const state = signingState(nda, signer);
  const organization = await Organization.findById(nda.organizationId)
    .select("name logoUrl preferences.primaryColor")
    .lean();
  const iso = (value: Date | null | undefined) => (value ? new Date(value).toISOString() : null);
  const signedCount = nda.signers.filter((candidate) => candidate.status === "signed").length;
  const profileDefaults: Record<string, string> = {
    name: signer.name,
    company: signer.company,
    title: signer.title,
  };

  return {
    state,
    nda: {
      reference: nda.reference,
      title: nda.title,
      kind: nda.kind,
      message: nda.message,
      pageCount: nda.document.pageCount,
      sentAt: iso(nda.sentAt),
      expiresAt: iso(nda.expiresAt),
      completedAt: iso(nda.completedAt),
      voidReason: state === "voided" ? nda.voidReason : null,
    },
    organization: {
      name: organization?.name?.trim() || "Inboundr",
      logoUrl: await resolvePublicImageUrl(organization?.logoUrl),
      primaryColor: organization?.preferences?.primaryColor ?? null,
    },
    sender: { name: nda.createdByName, email: nda.createdByEmail },
    signer: {
      id: signer.id,
      name: signer.name,
      email: signer.email,
      company: signer.company,
      title: signer.title,
      role: signer.role,
      status: signer.status,
      consentAcceptedAt: iso(signer.consentAcceptedAt),
      signedAt: iso(signer.signedAt),
    },
    // Names only: other parties' email addresses stay private.
    parties: nda.signers.map((party) => ({
      name: party.name,
      role: party.role,
      status: party.status,
      isYou: party.id === signer.id,
    })),
    fields:
      state === "ready"
        ? nda.fields
            .filter((field) => field.signerId === signer.id)
            .map((field) => ({
              id: field.id,
              type: field.type,
              page: field.page,
              x: field.x,
              y: field.y,
              width: field.width,
              height: field.height,
              required: field.required,
              label: field.label,
              defaultValue: profileDefaults[field.type] ?? "",
            }))
        : [],
    // Changes whenever the rendered document does, so clients can cache it.
    documentVersion: `${nda.status}-${signedCount}`,
    canViewDocument: state === "ready" || state === "signed" || state === "completed",
  };
}

/* ------------------------------------------------------------------ */
/* Scheduled sweeps                                                     */
/* ------------------------------------------------------------------ */

export async function expireOverdueNdas(): Promise<number> {
  const overdue = await Nda.find({ status: "sent", expiresAt: { $lte: new Date() } }).limit(200);
  let expired = 0;
  for (const nda of overdue) {
    try {
      if (await expireNda(nda)) expired += 1;
    } catch (err) {
      console.error(`Failed to expire NDA ${nda.reference}:`, err);
    }
  }
  return expired;
}

export async function sendDueNdaReminders(): Promise<number> {
  const now = Date.now();
  // Streamed rather than capped: a fixed limit would starve the same NDAs every run
  // once more than that many are out for signature.
  const candidates = Nda.find({
    status: "sent",
    reminderIntervalDays: { $ne: null },
    $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date(now) } }],
  }).cursor();

  let reminded = 0;
  for await (const nda of candidates) {
    const intervalMs = (nda.reminderIntervalDays ?? 0) * DAY_MS;
    if (intervalMs <= 0) continue;

    const due = nda.signers.filter((signer) => {
      if (signer.status !== "sent" && signer.status !== "viewed") return false;
      if (!isSignerTurn(nda, signer)) return false;
      if (signer.reminderCount >= MAX_AUTOMATIC_REMINDERS) return false;
      const last = signer.lastReminderAt ?? signer.sentAt;
      return Boolean(last) && now - new Date(last!).getTime() >= intervalMs;
    });
    if (due.length === 0) continue;

    try {
      const orgName = await organizationName(nda.organizationId);
      for (const signer of due) {
        if (await remindSigner({ nda, signer, organizationName: orgName })) reminded += 1;
      }
    } catch (err) {
      console.error(`Failed to send automatic reminders for ${nda.reference}:`, err);
    }
  }
  return reminded;
}

export { signingUrlForSigner };
