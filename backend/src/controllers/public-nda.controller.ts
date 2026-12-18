import type { Request, Response } from "express";
import {
  acceptSigningConsent,
  currentNdaDocument,
  declineNdaSigning,
  loadSigningSession,
  recordSigningView,
  serializeSigningSession,
  signingState,
  submitNdaSignature,
} from "../services/nda-signing.service";
import { NdaError, ndaRequestContext, recordNdaEvent } from "../services/nda.service";

function fail(res: Response, err: unknown, fallback: string): void {
  if (err instanceof NdaError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  console.error(`${fallback}:`, err);
  res.status(500).json({ error: fallback });
}

function token(req: Request): string {
  return String(req.params.token ?? "");
}

/** Signing pages are private to the link holder: never cache or index them. */
function privateResponse(res: Response): void {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
}

export async function getSigningSession(req: Request, res: Response): Promise<void> {
  try {
    privateResponse(res);
    const session = await loadSigningSession(token(req));
    await recordSigningView(session, ndaRequestContext(req));
    res.json(await serializeSigningSession(session));
  } catch (err) {
    fail(res, err, "Failed to load this document");
  }
}

export async function getSigningDocument(req: Request, res: Response): Promise<void> {
  try {
    privateResponse(res);
    const session = await loadSigningSession(token(req));
    const { nda, signer } = session;
    const state = signingState(nda, signer);
    if (state !== "ready" && state !== "signed" && state !== "completed") {
      throw new NdaError("This document is not available", 403);
    }

    const buffer = await currentNdaDocument(nda);
    const download = req.query.download === "1" || req.query.download === "true";
    if (download && state === "completed") {
      await recordNdaEvent({
        nda,
        type: "downloaded",
        actorType: "signer",
        signerId: signer.id,
        actorName: signer.name,
        actorEmail: signer.email,
        context: ndaRequestContext(req),
      });
    }

    const suffix = state === "completed" ? " - signed" : "";
    const fileName = `${nda.reference}${suffix}.pdf`.replace(/[^a-zA-Z0-9._ -]+/g, "_");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Length", String(buffer.length));
    res.setHeader(
      "Content-Disposition",
      `${download ? "attachment" : "inline"}; filename="${fileName}"`
    );
    res.end(buffer);
  } catch (err) {
    fail(res, err, "Failed to load this document");
  }
}

export async function acceptConsent(req: Request, res: Response): Promise<void> {
  try {
    privateResponse(res);
    const session = await loadSigningSession(token(req));
    await acceptSigningConsent(session, ndaRequestContext(req));
    res.json(await serializeSigningSession(session));
  } catch (err) {
    fail(res, err, "Failed to record consent");
  }
}

export async function submitSignature(req: Request, res: Response): Promise<void> {
  try {
    privateResponse(res);
    const session = await loadSigningSession(token(req));
    await submitNdaSignature({
      session,
      body: (req.body ?? {}) as Record<string, unknown>,
      context: ndaRequestContext(req),
    });
    res.json(await serializeSigningSession(await loadSigningSession(token(req))));
  } catch (err) {
    fail(res, err, "Failed to submit your signature");
  }
}

export async function declineSigning(req: Request, res: Response): Promise<void> {
  try {
    privateResponse(res);
    const session = await loadSigningSession(token(req));
    await declineNdaSigning({
      session,
      reason: req.body?.reason,
      context: ndaRequestContext(req),
    });
    res.json(await serializeSigningSession(await loadSigningSession(token(req))));
  } catch (err) {
    fail(res, err, "Failed to decline this document");
  }
}
