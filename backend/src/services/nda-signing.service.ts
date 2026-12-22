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
import { OrganizationMember } from "../models/organization-member.model";
import { Organization } from "../models/organization.model";
import { getEmployeeAccessState } from "./employee-access.service";
import {
  ndaDashboardUrl,
  sendNdaCompletedEmails,
  sendNdaSignatureRequestEmail,
  sendNdaStatusEmail,
} from "./nda-email.service";
import type { BuildSignedNdaPdfInput } from "./nda-pdf.types";
import {
  SignatureImageError,
  buildSignedNdaPdf,
  isPrintableInSignedPdf,
  verifySignatureImage,
} from "./nda-signed-pdf.service";
import {
  NdaError,
  assertSignerPrintable,
  claimSignerDelivery,
  createSigningToken,
  describeNdaEvent,
  hashSigningToken,
  isValidNdaEmail,
  loadNdaOriginal,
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
import { resolveUsersByIds } from "./user-lookup.service";
import { decryptSecret } from "../lib/crypto";

const TOKEN_RE = /^[A-Za-z0-9_-]{40,64}$/;
const MAX_SIGNATURE_BYTES = 512 * 1024;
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

interface NdaContact {
  userId: string;
  name: string;
  email: string;
}

/**
 * Who hears about an NDA's outcome on the organization's side: its creator
 * while they are still a member who can use the NDA module, otherwise the
 * owners and admins who can. The completion email carries the signed copy,
 * so someone who has left must never be on this list.
 */
async function ndaContacts(nda: INda): Promise<NdaContact[]> {
  const members = await OrganizationMember.find({
    organizationId: nda.organizationId,
    $or: [{ userId: nda.createdByUserId }, { role: { $in: ["owner", "admin"] } }],
  })
    .select("_id userId role")
    .lean();
  const canUseNdas = async (member: (typeof members)[number]) => {
    const access = await getEmployeeAccessState({
      organizationId: nda.organizationId,
      organizationMemberId: member._id,
      role: member.role,
    });
    return access.enabled && (!access.restricted || access.allowedModules.includes("ndas"));
  };

  const creator = members.find((member) => member.userId === nda.createdByUserId);
  const chosen =
    creator && (await canUseNdas(creator))
      ? [creator]
      : (
          await Promise.all(
            members
              .filter((member) => member !== creator)
              .map(async (member) => ((await canUseNdas(member)) ? member : null))
          )
        ).filter((member) => member !== null);

  const users = await resolveUsersByIds(chosen.map((member) => member.userId));
  return chosen.flatMap((member) => {
    const user = users.get(member.userId);
    const isCreator = member.userId === nda.createdByUserId;
    const email = normalizeNdaEmail(user?.email || (isCreator ? nda.createdByEmail : ""));
    if (!isValidNdaEmail(email)) return [];
    return [{ userId: member.userId, name: user?.name || (isCreator ? nda.createdByName : ""), email }];
  });
}

async function notifyTeam(
  nda: INda,
  contacts: NdaContact[],
  notification: { type: string; title: string; body?: string }
): Promise<void> {
  await Promise.all(
    contacts.map((contact) =>
      createNotificationForRecipient({
        organizationId: nda.organizationId,
        recipientUserId: contact.userId,
        type: notification.type,
        title: notification.title,
        body: notification.body ?? null,
        actionUrl: `/ndas/${String(nda._id)}`,
        entityType: "nda",
        entityId: String(nda._id),
      }).catch((err) => console.warn(`Could not notify a member about ${nda.reference}:`, err))
    )
  );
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
      const claimedAt = new Date();
      // Lost to a dispatch running alongside this one: they are being emailed already.
      if (token && !(await claimSignerDelivery(nda, signer, claimedAt))) return;
      try {
        if (!token) throw new Error("Signing link is unavailable");
        await sendNdaSignatureRequestEmail({ nda, signer, token, organizationName: orgName });
        await recordSignerDelivery({ nda, signer });
        result.sent.push(signer.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Email could not be sent";
        console.error(`Failed to email NDA ${nda.reference} to a signer:`, err);
        await recordSignerDelivery({ nda, signer, claimedAt: token ? claimedAt : null, error: message }).catch(
          () => undefined
        );
        result.failed.push({ signerId: signer.id, name: signer.name, error: message });
      }
    })
  );
  return result;
}

export async function sendNda(input: {
  nda: INda;
  actor: NdaActor;
  revision?: unknown;
  context?: NdaRequestContext;
}): Promise<{ nda: INda; delivery: NdaDeliveryResult }> {
  const { nda, tokens } = await markNdaSent(input);
  const delivery = await dispatchSignatureRequests(nda, tokens);
  const fresh = (await Nda.findById(nda._id)) ?? nda;
  return { nda: fresh, delivery };
}

/**
 * Atomically takes the right to remind a signer so parallel sweeps cannot
 * double-send. The claim is bound to the signer's current link and address,
 * so a reminder built from a snapshot taken before a correction never reaches
 * the corrected-away recipient. For a signer still "pending" (their first email
 * failed) the reminder is the first delivery, so the claim also moves them to
 * "sent", which keeps a racing dispatch from emailing them too.
 */
async function claimReminder(nda: INda, signer: INdaSigner, now: Date): Promise<boolean> {
  const firstDelivery = signer.status === "pending";
  const result = await Nda.updateOne(
    {
      _id: nda._id,
      status: "sent",
      signers: {
        $elemMatch: {
          id: signer.id,
          email: signer.email,
          tokenHash: signer.tokenHash,
          status: firstDelivery ? "pending" : { $in: ["sent", "viewed"] },
          lastReminderAt: signer.lastReminderAt,
        },
      },
    },
    {
      $set: {
        "signers.$.lastReminderAt": now,
        ...(firstDelivery
          ? { "signers.$.status": "sent", "signers.$.sentAt": now, "signers.$.emailError": null }
          : {}),
      },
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
  const claimedAt = new Date();
  if (!(await claimReminder(nda, signer, claimedAt))) return false;
  const firstDelivery = signer.status === "pending";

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
      claimedAt: firstDelivery ? claimedAt : null,
      error: err instanceof Error ? err.message : "Email could not be sent",
    }).catch(() => undefined);
    return false;
  }

  if (!firstDelivery && signer.emailError) {
    await Nda.updateOne(
      { _id: nda._id, signers: { $elemMatch: { id: signer.id, tokenHash: signer.tokenHash } } },
      { $set: { "signers.$.emailError": null } }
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
  await assertSignerPrintable({ name, role: signer.role });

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
    loadNdaOriginal(nda),
    mode === "final" ? NdaEvent.find({ ndaId: nda._id }).sort({ createdAt: 1, _id: 1 }).lean() : [],
    organizationName(nda.organizationId),
  ]);

  // A preview can do without an image storage cannot return right now; the
  // certified copy fails instead and is built again on the next request.
  const loadImage = async (key: string | undefined): Promise<Buffer | null> => {
    if (!key) return null;
    try {
      return await getObjectBuffer(key);
    } catch (err) {
      if (mode === "final") throw err;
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

/*
 * In-progress previews are rebuilt only when what they show changes. The
 * signing page and dashboard can fetch the document many times a minute, and
 * each build loads, stamps and re-saves a PDF of up to 15MB.
 */
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const PREVIEW_CACHE_MAX_BYTES = 96 * 1024 * 1024;
const previewCache = new Map<string, { buffer: Buffer; expiresAt: number }>();
const previewBuilds = new Map<string, Promise<Buffer>>();
let previewCacheBytes = 0;

/** Changes whenever a preview's content would: the original, or anything a signature added. */
function previewKey(nda: INda): string {
  const signed = nda.signers
    .filter((signer) => signer.status === "signed")
    .map((signer) => [signer.id, signer.signedAt, signer.signature?.key ?? null, signer.initials?.key ?? null]);
  const values = nda.fields.filter((field) => field.value !== null).map((field) => [field.id, field.value]);
  return crypto
    .createHash("sha256")
    .update(JSON.stringify([String(nda._id), nda.document.key, nda.document.sha256, nda.title, signed, values]))
    .digest("hex");
}

function dropPreview(key: string): void {
  const entry = previewCache.get(key);
  if (!entry) return;
  previewCache.delete(key);
  previewCacheBytes -= entry.buffer.length;
}

function storePreview(key: string, buffer: Buffer): void {
  if (buffer.length > PREVIEW_CACHE_MAX_BYTES / 4) return;
  dropPreview(key);
  previewCache.set(key, { buffer, expiresAt: Date.now() + PREVIEW_TTL_MS });
  previewCacheBytes += buffer.length;
  // Map order is insertion order, so the first keys are the oldest.
  for (const oldest of previewCache.keys()) {
    if (previewCacheBytes <= PREVIEW_CACHE_MAX_BYTES) break;
    dropPreview(oldest);
  }
}

async function cachedPreview(nda: INda): Promise<Buffer> {
  const key = previewKey(nda);
  const hit = previewCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.buffer;
  if (hit) dropPreview(key);

  // Concurrent requests for the same preview share one build.
  let build = previewBuilds.get(key);
  if (!build) {
    build = (async () => {
      try {
        const { buffer } = await buildSignedNdaPdf(await signedPdfInput(nda, "preview"));
        storePreview(key, buffer);
        return buffer;
      } finally {
        previewBuilds.delete(key);
      }
    })();
    previewBuilds.set(key, build);
  }
  return build;
}

/**
 * The document as it stands right now: the certified copy once completed,
 * otherwise the original with any signatures collected so far stamped on.
 */
export async function currentNdaDocument(nda: INda): Promise<Buffer> {
  if (nda.status === "completed") return (await ensureSignedDocument(nda)).buffer;
  if (nda.signers.some((signer) => signer.status === "signed")) return cachedPreview(nda);
  return loadNdaOriginal(nda);
}

/* ------------------------------------------------------------------ */
/* Completion, decline, expiry                                          */
/* ------------------------------------------------------------------ */

/** Matches "sent" NDAs whose every signer has signed. */
const FULLY_SIGNED = {
  "signers.0": { $exists: true },
  signers: { $not: { $elemMatch: { status: { $ne: "signed" } } } },
};
/** Matches NDAs at least one signer has not signed, the only ones that may expire or be voided. */
const NOT_FULLY_SIGNED = { signers: { $elemMatch: { status: { $ne: "signed" } } } };

function isFullySigned(nda: Pick<INda, "signers">): boolean {
  return nda.signers.length > 0 && nda.signers.every((signer) => signer.status === "signed");
}

async function completeNdaIfReady(ndaId: Types.ObjectId): Promise<INda | null> {
  const now = new Date();
  const completed = await Nda.findOneAndUpdate(
    { _id: ndaId, status: "sent", ...FULLY_SIGNED },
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
    const [orgName, team] = await Promise.all([organizationName(completed.organizationId), ndaContacts(completed)]);
    await sendNdaCompletedEmails({ nda: completed, organizationName: orgName, pdf, team });
    await notifyTeam(completed, team, {
      type: "nda.completed",
      title: `${completed.title} is fully signed`,
      body: "Every party has signed. The completed copy is ready to download.",
    });
  })().catch((err) => console.error(`Post-completion steps failed for ${completed.reference}:`, err));

  return completed;
}

/**
 * Completes an NDA whose last signature was stored but whose completion never
 * ran (the process stopped, or a write failed, in between). Called whenever a
 * signer or the dashboard opens it and by the cron; harmless otherwise.
 */
export async function completeIfFullySigned(nda: INda): Promise<INda> {
  if (nda.status !== "sent" || !isFullySigned(nda)) return nda;
  try {
    return (await completeNdaIfReady(nda._id)) ?? (await Nda.findById(nda._id)) ?? nda;
  } catch (err) {
    console.error(`Could not complete fully signed NDA ${nda.reference}:`, err);
    return nda;
  }
}

async function expireNda(nda: INda): Promise<INda | null> {
  const now = new Date();
  const expired = await Nda.findOneAndUpdate(
    { _id: nda._id, status: "sent", expiresAt: { $lte: now }, ...NOT_FULLY_SIGNED },
    { $set: { status: "expired", expiredAt: now, lastActivityAt: now } },
    { returnDocument: "after" }
  );
  if (!expired) return null;

  await recordNdaEvent({ nda: expired, type: "expired", actorType: "system" });
  void (async () => {
    const [orgName, team] = await Promise.all([organizationName(expired.organizationId), ndaContacts(expired)]);
    await notifyTeam(expired, team, {
      type: "nda.expired",
      title: `${expired.title} expired`,
      body: "The signing deadline passed before every party signed.",
    });
    await Promise.all(
      team.map((contact) =>
        sendNdaStatusEmail({
          nda: expired,
          variant: "expired",
          organizationName: orgName,
          to: { name: contact.name, email: contact.email },
          actionUrl: ndaDashboardUrl(expired),
          actionLabel: "View NDA",
        })
      )
    );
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

  // Completion first: a fully signed NDA past its deadline is complete, not expired.
  let nda = await completeIfFullySigned(found);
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
      signers: {
        $elemMatch: { id: signer.id, tokenHash: signer.tokenHash, status: { $in: ["pending", "sent"] } },
      },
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
  // Every public write names the link that authenticated it: once a correction
  // rotates the link, a request still in flight from the old one matches nothing.
  const result = await Nda.updateOne(
    {
      _id: nda._id,
      status: "sent",
      signers: {
        $elemMatch: {
          id: signer.id,
          tokenHash: signer.tokenHash,
          status: { $in: OPEN_SIGNER_STATUSES },
          consentAcceptedAt: null,
        },
      },
    },
    { $set: { "signers.$.consentAcceptedAt": now } }
  );
  if (result.modifiedCount === 0) return;
  signer.consentAcceptedAt = now;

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

async function parseSignatureImage(
  value: unknown,
  label: string
): Promise<{ buffer: Buffer; kind: NdaSignatureKind } | null> {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const dataUrl = String(raw.dataUrl ?? "");
  if (!dataUrl) return null;

  const prefix = "data:image/png;base64,";
  if (!dataUrl.startsWith(prefix)) throw new NdaError(`${label} must be a PNG image`);
  const buffer = Buffer.from(dataUrl.slice(prefix.length), "base64");
  if (buffer.length > MAX_SIGNATURE_BYTES) throw new NdaError(`${label} image is too large`);
  // A few hundred bytes of PNG can expand to billions of pixels when stamped, and
  // a damaged one would leave the signed copy without this signature, so the
  // image is proven to decode, within the size limit, before anything is stored.
  try {
    await verifySignatureImage(buffer);
  } catch (err) {
    if (err instanceof SignatureImageError && err.problem === "too_large") {
      throw new NdaError(`${label} image is too large`);
    }
    throw new NdaError(`${label} must be a valid PNG image`);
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

  const signature = needsSignature ? await parseSignatureImage(body.signature, "Signature") : null;
  const initials = needsInitials ? await parseSignatureImage(body.initials, "Initials") : null;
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
    const label = field.label || FIELD_LABELS[field.type] || "a required field";
    if (field.required && !value) {
      throw new NdaError(`Fill in "${label}" before finishing`);
    }
    // Stamped as typed or not at all: text the PDF fonts lack would print as "?".
    if (!(await isPrintableInSignedPdf(value))) {
      throw new NdaError(
        `"${label}" can't be printed on the signed document in this script yet. Please type it in Latin letters.`
      );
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
    storeImage(signature, "signature"),
    storeImage(initials, "initials"),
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
      signers: {
        $elemMatch: { id: signer.id, tokenHash: signer.tokenHash, status: { $in: OPEN_SIGNER_STATUSES } },
      },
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

  // The signature is stored. Everything below is follow-up work and must never
  // turn it into an error for the signer. If completion does not run here, the
  // next time anyone opens the NDA, or the hourly cron, completes it.
  try {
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

    const completed = await completeNdaIfReady(nda._id);
    if (completed) return completed;

    const fresh = await Nda.findById(nda._id);
    if (!fresh) return nda;
    const signedCount = fresh.signers.filter((candidate) => candidate.status === "signed").length;
    void ndaContacts(fresh)
      .then((team) =>
        notifyTeam(fresh, team, {
          type: "nda.signed",
          title: `${signer.name} signed ${fresh.title}`,
          body: `${signedCount} of ${fresh.signers.length} parties have signed.`,
        })
      )
      .catch((err) => console.warn(`Could not notify the team about ${fresh.reference}:`, err));
    void dispatchSignatureRequests(fresh).catch((err) =>
      console.error(`Failed to notify the next signer of ${fresh.reference}:`, err)
    );
    return fresh;
  } catch (err) {
    console.error(`Post-signing steps failed for ${nda.reference}:`, err);
    return (await Nda.findById(nda._id).catch(() => null)) ?? nda;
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
      signers: {
        $elemMatch: { id: signer.id, tokenHash: signer.tokenHash, status: { $in: OPEN_SIGNER_STATUSES } },
      },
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
    const [orgName, team] = await Promise.all([organizationName(declined.organizationId), ndaContacts(declined)]);
    await notifyTeam(declined, team, {
      type: "nda.declined",
      title: `${signer.name} declined to sign ${declined.title}`,
      body: reason || undefined,
    });
    await Promise.all(
      team.map((contact) =>
        sendNdaStatusEmail({
          nda: declined,
          variant: "declined",
          organizationName: orgName,
          to: { name: contact.name, email: contact.email },
          actorName: signer.name,
          reason,
          actionUrl: ndaDashboardUrl(declined),
          actionLabel: "View NDA",
        })
      )
    );
    // Parties who already signed should know the agreement will not complete.
    const teamEmails = new Set(team.map((contact) => contact.email));
    await Promise.all(
      declined.signers
        .filter((other) => other.status === "signed" && !teamEmails.has(other.email))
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

/** Completes "sent" NDAs every signer has signed; run before expiry so none of them is expired instead. */
export async function completeStalledNdas(): Promise<number> {
  const stalled = await Nda.find({ status: "sent", ...FULLY_SIGNED }).select("_id reference").limit(200).lean();
  let completed = 0;
  for (const nda of stalled) {
    try {
      if (await completeNdaIfReady(nda._id)) completed += 1;
    } catch (err) {
      console.error(`Failed to complete NDA ${nda.reference}:`, err);
    }
  }
  return completed;
}

export async function expireOverdueNdas(): Promise<number> {
  const overdue = await Nda.find({ status: "sent", expiresAt: { $lte: new Date() }, ...NOT_FULLY_SIGNED }).limit(200);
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
