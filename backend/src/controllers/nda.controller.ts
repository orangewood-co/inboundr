import type { Request, Response } from "express";
import mongoose from "mongoose";
import type { OrganizationRequest } from "../middleware/auth.middleware";
import { NdaTemplate, type INdaTemplate } from "../models/nda-template.model";
import type { INdaTemplateData } from "../models/nda.model";
import { generateNdaDocumentPdf } from "../services/nda-document-pdf.service";
import {
  completeIfFullySigned,
  correctSentSigner,
  currentNdaDocument,
  ensureSignedDocument,
  notifyNdaVoided,
  sendNda,
  sendNdaReminders,
} from "../services/nda-signing.service";
import { BUILTIN_NDA_TEMPLATES, NDA_TEMPLATE_PLACEHOLDERS } from "../services/nda-templates";
import {
  NDA_MAX_PDF_BYTES,
  NDA_STORAGE_SCOPE,
  NdaError,
  createNdaDraft,
  deleteOrArchiveNda,
  duplicateNda,
  findOrganizationNda,
  listNdas,
  loadNdaOriginal,
  ndaRequestContext,
  normalizeTemplateContent,
  recordNdaDownload,
  recordNdaEvent,
  resolveNdaTemplate,
  restoreNda,
  serializeNdaDetail,
  signingUrlForSigner,
  updateNdaDraft,
  voidNda,
  type NdaActor,
} from "../services/nda.service";
import { createPresignedUpload } from "../services/storage.service";

function actorFrom(req: Request): NdaActor {
  const { user } = req as OrganizationRequest;
  return { id: user.id, name: user.name ?? "", email: (user.email ?? "").toLowerCase() };
}

function fail(res: Response, err: unknown, fallback: string): void {
  if (err instanceof NdaError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  console.error(`${fallback}:`, err);
  res.status(500).json({ error: fallback });
}

function sendPdf(res: Response, buffer: Buffer, fileName: string, download: boolean): void {
  const safeName = fileName.replace(/[^a-zA-Z0-9._ -]+/g, "_").slice(0, 140) || "document.pdf";
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Length", String(buffer.length));
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader(
    "Content-Disposition",
    `${download ? "attachment" : "inline"}; filename="${safeName}"`
  );
  res.end(buffer);
}

/* ------------------------------------------------------------------ */
/* Templates                                                            */
/* ------------------------------------------------------------------ */

function serializeTemplate(template: INdaTemplate) {
  return {
    id: String(template._id),
    name: template.name,
    description: template.description,
    kind: template.kind,
    builtin: false,
    content: template.content,
    updatedAt: template.updatedAt,
  };
}

export async function listNdaTemplates(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    const custom = await NdaTemplate.find({ organizationId: organization._id, archivedAt: null })
      .sort({ updatedAt: -1 })
      .lean();
    res.json({
      templates: [
        ...BUILTIN_NDA_TEMPLATES.map((template) => ({
          id: template.id,
          name: template.name,
          description: template.description,
          kind: template.kind,
          builtin: true,
          content: template.content,
          updatedAt: null,
        })),
        ...custom.map((template) => serializeTemplate(template as unknown as INdaTemplate)),
      ],
      placeholders: NDA_TEMPLATE_PLACEHOLDERS,
    });
  } catch (err) {
    fail(res, err, "Failed to load NDA templates");
  }
}

function templateInput(body: Record<string, unknown>) {
  const name = String(body.name ?? "").trim().slice(0, 120);
  if (!name) throw new NdaError("Template name is required");
  return {
    name,
    description: String(body.description ?? "").trim().slice(0, 500),
    kind: body.kind === "one_way" ? ("one_way" as const) : ("mutual" as const),
    content: normalizeTemplateContent(body.content),
  };
}

export async function createNdaTemplate(req: Request, res: Response): Promise<void> {
  try {
    const { organization, user } = req as OrganizationRequest;
    const template = await NdaTemplate.create({
      ...templateInput(req.body ?? {}),
      organizationId: organization._id,
      createdByUserId: user.id,
    });
    res.status(201).json(serializeTemplate(template));
  } catch (err) {
    fail(res, err, "Failed to create NDA template");
  }
}

export async function updateNdaTemplate(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    const id = String(req.params.templateId ?? "");
    if (!mongoose.Types.ObjectId.isValid(id)) throw new NdaError("Template not found", 404);

    const template = await NdaTemplate.findOneAndUpdate(
      { _id: id, organizationId: organization._id, archivedAt: null },
      { $set: templateInput(req.body ?? {}) },
      { returnDocument: "after", runValidators: true }
    );
    if (!template) throw new NdaError("Template not found", 404);
    res.json(serializeTemplate(template));
  } catch (err) {
    fail(res, err, "Failed to update NDA template");
  }
}

export async function archiveNdaTemplate(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    const id = String(req.params.templateId ?? "");
    if (!mongoose.Types.ObjectId.isValid(id)) throw new NdaError("Template not found", 404);

    const result = await NdaTemplate.updateOne(
      { _id: id, organizationId: organization._id, archivedAt: null },
      { $set: { archivedAt: new Date() } }
    );
    if (result.matchedCount === 0) throw new NdaError("Template not found", 404);
    res.json({ success: true });
  } catch (err) {
    fail(res, err, "Failed to delete NDA template");
  }
}

/**
 * Previews render while the form is still half-filled, so blanks fall back
 * to bracketed stand-ins instead of failing validation.
 */
function previewTemplateData(value: unknown): INdaTemplateData {
  const raw = (value ?? {}) as Record<string, unknown>;
  const pick = (input: unknown, fallback: string, max = 500) =>
    String(input ?? "").trim().slice(0, max) || fallback;
  const party = (input: unknown, label: string) => {
    const source = (input ?? {}) as Record<string, unknown>;
    return {
      name: pick(source.name, `[${label} Name]`, 200),
      address: pick(source.address, `[${label} Address]`),
      signatoryName: pick(source.signatoryName, "[Signatory Name]", 160),
      signatoryTitle: pick(source.signatoryTitle, "[Title]", 160),
      signatoryEmail: pick(source.signatoryEmail, "signatory@example.com", 320),
    };
  };
  const years = (input: unknown, fallback: number) => {
    const parsed = Math.round(Number(input));
    return Number.isFinite(parsed) && parsed >= 1 && parsed <= 20 ? parsed : fallback;
  };
  const effectiveDate = String(raw.effectiveDate ?? "");

  return {
    effectiveDate: /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)
      ? effectiveDate
      : new Date().toISOString().slice(0, 10),
    partyA: party(raw.partyA, "Your Company"),
    partyB: party(raw.partyB, "Counterparty"),
    purpose: pick(raw.purpose, "[Purpose of Disclosure]", 1000),
    termYears: years(raw.termYears, 2),
    confidentialityYears: years(raw.confidentialityYears, 3),
    governingLaw: pick(raw.governingLaw, "India", 120),
    jurisdiction: pick(raw.jurisdiction, "[Jurisdiction]", 120),
    disclosingParty: raw.disclosingParty === "partyB" ? "partyB" : "partyA",
  };
}

export async function previewNdaTemplate(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    const body = (req.body ?? {}) as Record<string, unknown>;

    const template = body.content
      ? {
          kind: body.kind === "one_way" ? ("one_way" as const) : ("mutual" as const),
          content: normalizeTemplateContent(body.content),
        }
      : await resolveNdaTemplate(organization._id, body.templateId);

    const generated = await generateNdaDocumentPdf({
      content: template.content,
      kind: template.kind,
      data: previewTemplateData(body.templateData),
      reference: "PREVIEW",
    });
    sendPdf(res, generated.buffer, "nda-preview.pdf", false);
  } catch (err) {
    fail(res, err, "Failed to generate NDA preview");
  }
}

/* ------------------------------------------------------------------ */
/* Uploads                                                              */
/* ------------------------------------------------------------------ */

export async function presignNdaUpload(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const fileName = String(body.fileName ?? "").trim();
    const contentType = String(body.contentType ?? "").trim().toLowerCase();
    const size = Number(body.size ?? 0);

    if (!fileName) throw new NdaError("File name is required");
    if (contentType !== "application/pdf") throw new NdaError("Only PDF documents can be uploaded");
    if (!Number.isSafeInteger(size) || size <= 0) throw new NdaError("File size is required");
    if (size > NDA_MAX_PDF_BYTES) {
      throw new NdaError(`PDF must be ${NDA_MAX_PDF_BYTES / 1024 / 1024}MB or smaller`);
    }

    res.json(
      await createPresignedUpload(
        {
          scope: NDA_STORAGE_SCOPE,
          organizationId: String(organization._id),
          fileName,
          contentType,
          size,
          prefixParts: ["uploads"],
        },
        // Storage then refuses any body that is not exactly the size checked above.
        { bindContentLength: true }
      )
    );
  } catch (err) {
    fail(res, err, "Failed to create upload URL");
  }
}

/* ------------------------------------------------------------------ */
/* NDAs                                                                 */
/* ------------------------------------------------------------------ */

export async function listOrganizationNdas(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    res.json(
      await listNdas({
        organizationId: organization._id,
        status: String(req.query.status ?? ""),
        search: String(req.query.q ?? ""),
        customerId: String(req.query.customerId ?? ""),
        page: Number(req.query.page ?? 1) || 1,
        limit: Number(req.query.limit ?? 25) || 25,
      })
    );
  } catch (err) {
    fail(res, err, "Failed to fetch NDAs");
  }
}

export async function createNda(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    const nda = await createNdaDraft({
      organization,
      actor: actorFrom(req),
      body: (req.body ?? {}) as Record<string, unknown>,
      context: ndaRequestContext(req),
    });
    res.status(201).json(await serializeNdaDetail(nda));
  } catch (err) {
    fail(res, err, "Failed to create NDA");
  }
}

/** Loads an NDA the dashboard is opening, finishing it first if everyone signed but completion never ran. */
async function openNda(req: Request) {
  const { organization } = req as OrganizationRequest;
  return completeIfFullySigned(await findOrganizationNda(organization._id, String(req.params.id ?? "")));
}

export async function getNda(req: Request, res: Response): Promise<void> {
  try {
    const nda = await openNda(req);
    res.json(await serializeNdaDetail(nda));
  } catch (err) {
    fail(res, err, "Failed to fetch NDA");
  }
}

export async function updateNda(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    const nda = await findOrganizationNda(organization._id, String(req.params.id ?? ""));
    const updated = await updateNdaDraft({ nda, body: (req.body ?? {}) as Record<string, unknown> });
    res.json(await serializeNdaDetail(updated));
  } catch (err) {
    fail(res, err, "Failed to update NDA");
  }
}

export async function deleteNda(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    const nda = await findOrganizationNda(organization._id, String(req.params.id ?? ""));
    res.json({ result: await deleteOrArchiveNda(nda) });
  } catch (err) {
    fail(res, err, "Failed to remove NDA");
  }
}

export async function restoreArchivedNda(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    const nda = await findOrganizationNda(organization._id, String(req.params.id ?? ""));
    await restoreNda(nda);
    res.json({ success: true });
  } catch (err) {
    fail(res, err, "Failed to restore NDA");
  }
}

export async function sendNdaForSignature(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    const nda = await findOrganizationNda(organization._id, String(req.params.id ?? ""));
    const { nda: sent, delivery } = await sendNda({
      nda,
      actor: actorFrom(req),
      revision: req.body?.revision,
      context: ndaRequestContext(req),
    });
    res.json({ nda: await serializeNdaDetail(sent), delivery });
  } catch (err) {
    fail(res, err, "Failed to send NDA");
  }
}

export async function remindNdaSigners(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    const nda = await findOrganizationNda(organization._id, String(req.params.id ?? ""));
    const signerId = String(req.body?.signerId ?? "").trim() || null;
    const { reminded } = await sendNdaReminders({
      nda,
      actor: actorFrom(req),
      signerId,
      context: ndaRequestContext(req),
    });
    const fresh = await findOrganizationNda(organization._id, String(nda._id));
    res.json({ reminded, nda: await serializeNdaDetail(fresh) });
  } catch (err) {
    fail(res, err, "Failed to send reminder");
  }
}

export async function voidNdaRequest(req: Request, res: Response): Promise<void> {
  try {
    const nda = await openNda(req);
    const actor = actorFrom(req);
    const voided = await voidNda({
      nda,
      actor,
      reason: req.body?.reason,
      context: ndaRequestContext(req),
    });
    void notifyNdaVoided(voided, actor).catch((err) =>
      console.error(`Failed to notify signers that ${voided.reference} was voided:`, err)
    );
    res.json(await serializeNdaDetail(voided));
  } catch (err) {
    fail(res, err, "Failed to void NDA");
  }
}

export async function duplicateNdaRequest(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    const nda = await findOrganizationNda(organization._id, String(req.params.id ?? ""));
    const copy = await duplicateNda({
      nda,
      actor: actorFrom(req),
      context: ndaRequestContext(req),
    });
    res.status(201).json(await serializeNdaDetail(copy));
  } catch (err) {
    fail(res, err, "Failed to duplicate NDA");
  }
}

/**
 * Streams the PDF through the API instead of handing out storage URLs, so
 * access always goes through the module's permission checks.
 *
 * variant: "original" (as created), "current" (signatures collected so far,
 * the default) or "signed" (certified copy, completed NDAs only).
 */
export async function getNdaDocument(req: Request, res: Response): Promise<void> {
  try {
    const nda = await openNda(req);
    const variant = String(req.query.variant ?? "current");
    const download = req.query.download === "1" || req.query.download === "true";

    let buffer: Buffer;
    let fileName: string;
    if (variant === "original") {
      buffer = await loadNdaOriginal(nda);
      fileName = nda.document.originalName;
    } else if (variant === "signed") {
      buffer = (await ensureSignedDocument(nda)).buffer;
      fileName = `${nda.reference} - signed.pdf`;
    } else {
      buffer = await currentNdaDocument(nda);
      fileName = nda.status === "completed" ? `${nda.reference} - signed.pdf` : nda.document.originalName;
    }

    if (download) {
      const actor = actorFrom(req);
      await recordNdaDownload({
        nda,
        variant,
        actor: { userId: actor.id, name: actor.name, email: actor.email },
        context: ndaRequestContext(req),
      });
    }
    sendPdf(res, buffer, fileName, download);
  } catch (err) {
    fail(res, err, "Failed to load NDA document");
  }
}

export async function getNdaSignerLink(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    const nda = await findOrganizationNda(organization._id, String(req.params.id ?? ""));
    if (nda.status === "draft") throw new NdaError("Send this NDA to create signing links", 409);

    const signer = nda.signers.find((candidate) => candidate.id === String(req.params.signerId ?? ""));
    if (!signer) throw new NdaError("Signer not found", 404);
    const url = signingUrlForSigner(signer);
    if (!url) throw new NdaError("Signing link is unavailable for this signer", 409);

    const actor = actorFrom(req);
    // A copied link is a way to sign as this party, so it is only handed out once the copy is on record.
    const recorded = await recordNdaEvent({
      nda,
      type: "link_copied",
      actorType: "user",
      actorUserId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      signerId: signer.id,
      context: ndaRequestContext(req),
      metadata: { signerName: signer.name },
    });
    if (!recorded) throw new NdaError("Could not load the signing link. Please try again.", 503);
    res.json({ url });
  } catch (err) {
    fail(res, err, "Failed to load signing link");
  }
}

export async function correctNdaSigner(req: Request, res: Response): Promise<void> {
  try {
    const { organization } = req as OrganizationRequest;
    const nda = await findOrganizationNda(organization._id, String(req.params.id ?? ""));
    const { nda: updated, delivery } = await correctSentSigner({
      nda,
      signerId: String(req.params.signerId ?? ""),
      body: (req.body ?? {}) as Record<string, unknown>,
      actor: actorFrom(req),
      context: ndaRequestContext(req),
    });
    res.json({ nda: await serializeNdaDetail(updated), delivery });
  } catch (err) {
    fail(res, err, "Failed to update signer");
  }
}
