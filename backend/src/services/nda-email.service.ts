import { createElement } from "react";
import { frontendOrigin } from "../config/origins.config";
import { NdaCompletedEmail } from "../emails/nda-completed";
import { NdaSignatureRequestEmail } from "../emails/nda-signature-request";
import { NdaStatusEmail, type NdaStatusEmailVariant } from "../emails/nda-status";
import { sendEmail } from "../lib/email";
import type { INda, INdaSigner } from "../models/nda.model";
import { isValidNdaEmail, signingUrlForSigner, signingUrlForToken } from "./nda.service";

// SES caps a raw message at 10MB and base64 inflates attachments by a third,
// so larger signed PDFs are delivered as a link only.
const MAX_ATTACHMENT_BYTES = 7 * 1024 * 1024;

const dateFormatter = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "UTC" });
const dateTimeFormatter = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

function formatDate(value: Date | null | undefined): string | null {
  return value ? dateFormatter.format(new Date(value)) : null;
}

function formatDateTime(value: Date | null | undefined): string {
  return value ? `${dateTimeFormatter.format(new Date(value))} UTC` : "";
}

function replyTo(nda: Pick<INda, "createdByEmail">): string[] | undefined {
  return isValidNdaEmail(nda.createdByEmail) ? [nda.createdByEmail] : undefined;
}

export function ndaDashboardUrl(nda: Pick<INda, "_id">): string {
  return `${frontendOrigin}/ndas/${String(nda._id)}`;
}

function senderLabel(nda: Pick<INda, "createdByName">, organizationName: string): string {
  return nda.createdByName || organizationName;
}

export async function sendNdaSignatureRequestEmail(input: {
  nda: INda;
  signer: INdaSigner;
  token: string;
  organizationName: string;
  isReminder?: boolean;
}): Promise<void> {
  const { nda, signer, organizationName } = input;
  const sender = senderLabel(nda, organizationName);
  const subject = input.isReminder
    ? `Reminder: ${sender} is waiting for your signature on ${nda.title}`
    : `${sender} sent you ${nda.title} to sign`;

  await sendEmail({
    to: signer.email,
    subject,
    replyTo: replyTo(nda),
    react: createElement(NdaSignatureRequestEmail, {
      organizationName,
      senderName: sender,
      senderEmail: nda.createdByEmail || null,
      signerName: signer.name,
      ndaTitle: nda.title,
      reference: nda.reference,
      message: nda.message || null,
      signingUrl: signingUrlForToken(input.token),
      expiresAt: formatDate(nda.expiresAt),
      isReminder: Boolean(input.isReminder),
    }),
  });
}

/**
 * Sends the fully signed copy to every signer and to the organization's side
 * (`team`: the creator, or owners and admins if the creator has left).
 */
export async function sendNdaCompletedEmails(input: {
  nda: INda;
  organizationName: string;
  pdf: Buffer | null;
  team: Array<{ name: string; email: string }>;
}): Promise<void> {
  const { nda, organizationName, pdf } = input;
  const attach = Boolean(pdf && pdf.length <= MAX_ATTACHMENT_BYTES);
  const attachments =
    attach && pdf
      ? [
          {
            filename: `${nda.reference} - signed.pdf`,
            contentType: "application/pdf",
            content: pdf,
          },
        ]
      : [];
  const signers = nda.signers.map((signer) => ({
    name: signer.name,
    signedAt: formatDateTime(signer.signedAt),
  }));

  const recipients = new Map<string, { name: string; viewUrl: string | null }>();
  for (const signer of nda.signers) {
    recipients.set(signer.email, { name: signer.name, viewUrl: signingUrlForSigner(signer) });
  }
  // The organization's side gets the dashboard link, even when they also signed.
  for (const member of input.team) {
    if (!isValidNdaEmail(member.email)) continue;
    recipients.set(member.email, { name: member.name || organizationName, viewUrl: ndaDashboardUrl(nda) });
  }

  await Promise.allSettled(
    [...recipients.entries()].map(async ([email, recipient]) => {
      try {
        await sendEmail({
          to: email,
          subject: `Completed: ${nda.title}`,
          replyTo: replyTo(nda),
          attachments,
          react: createElement(NdaCompletedEmail, {
            organizationName,
            recipientName: recipient.name,
            ndaTitle: nda.title,
            reference: nda.reference,
            signers,
            viewUrl: recipient.viewUrl,
            attached: attach,
          }),
        });
      } catch (err) {
        console.error(`Failed to send completed NDA email for ${nda.reference}:`, err);
      }
    })
  );
}

const STATUS_SUBJECTS: Record<NdaStatusEmailVariant, (title: string, actor: string) => string> = {
  declined: (title, actor) => `${actor} declined to sign ${title}`,
  voided: (title) => `Voided: ${title}`,
  expired: (title) => `Expired: ${title}`,
  signed: (title, actor) => `${actor} signed ${title}`,
};

export async function sendNdaStatusEmail(input: {
  nda: INda;
  variant: NdaStatusEmailVariant;
  organizationName: string;
  to: { name: string; email: string };
  actorName?: string | null;
  reason?: string | null;
  actionUrl?: string | null;
  actionLabel?: string | null;
}): Promise<void> {
  const { nda, variant, organizationName, to } = input;
  if (!isValidNdaEmail(to.email)) return;

  try {
    await sendEmail({
      to: to.email,
      subject: STATUS_SUBJECTS[variant](nda.title, input.actorName || "A signer"),
      replyTo: replyTo(nda),
      react: createElement(NdaStatusEmail, {
        variant,
        organizationName,
        recipientName: to.name,
        ndaTitle: nda.title,
        reference: nda.reference,
        actorName: input.actorName ?? null,
        reason: input.reason ?? null,
        actionUrl: input.actionUrl ?? null,
        actionLabel: input.actionLabel ?? null,
      }),
    });
  } catch (err) {
    console.error(`Failed to send NDA ${variant} email for ${nda.reference}:`, err);
  }
}
