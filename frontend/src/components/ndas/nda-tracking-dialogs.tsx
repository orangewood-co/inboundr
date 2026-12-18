import { useId, useState, type FormEvent } from "react"
import { useNavigate } from "@tanstack/react-router"
import { AlertTriangleIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { correctNdaSigner, deleteNda, voidNda, type NdaDetail, type NdaSigner } from "@/lib/ndas"

import { errorMessage, formatNames, isOpenSigner, isSignersTurn, plural, sameEmail } from "./nda-tracking-utils"

const VOID_REASON_MAX = 1000
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/*
 * Form state lives in components rendered inside DialogContent: Radix unmounts
 * the content on close, so each opening starts fresh, while background
 * refreshes of `nda` re-render the form without resetting what was typed.
 */

function StaleNotice({ children }: { children: string }) {
  return (
    <p className="flex gap-2 rounded-md border border-warning/30 bg-warning/10 p-2.5 text-xs text-foreground">
      <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-warning" />
      {children}
    </p>
  )
}

/* ------------------------------------------------------------------ */
/* Void                                                                 */
/* ------------------------------------------------------------------ */

export function NdaTrackingVoidDialog({
  nda,
  open,
  onOpenChange,
  onVoided,
}: {
  nda: NdaDetail
  open: boolean
  onOpenChange: (open: boolean) => void
  onVoided: (nda: NdaDetail) => void
}) {
  const [submitting, setSubmitting] = useState(false)

  async function submit(reason: string) {
    setSubmitting(true)
    try {
      const updated = await voidNda(nda._id, reason.trim())
      onVoided(updated)
      onOpenChange(false)
      const notified = updated.signers.filter((signer) => signer.status !== "pending").length
      toast.success(
        notified > 0
          ? `NDA voided. ${plural(notified, "signer")} who received it ${notified === 1 ? "is" : "are"} being notified.`
          : "NDA voided"
      )
    } catch (error) {
      toast.error(errorMessage(error, "Failed to void the NDA"))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogContent>
        <VoidForm nda={nda} submitting={submitting} onCancel={() => onOpenChange(false)} onSubmit={submit} />
      </DialogContent>
    </Dialog>
  )
}

function VoidForm({
  nda,
  submitting,
  onCancel,
  onSubmit,
}: {
  nda: NdaDetail
  submitting: boolean
  onCancel: () => void
  onSubmit: (reason: string) => void
}) {
  const reasonId = useId()
  const hintId = useId()
  const [reason, setReason] = useState("")
  const stillSent = nda.status === "sent"
  const reached = nda.signers.filter((signer) => signer.status !== "pending").length

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (stillSent && !submitting) onSubmit(reason)
  }

  return (
    <form onSubmit={handleSubmit} className="grid gap-5">
      <DialogHeader>
        <DialogTitle>Void This NDA?</DialogTitle>
        <DialogDescription>
          Voiding cancels the signature request for everyone. It can&apos;t be undone.
        </DialogDescription>
      </DialogHeader>

      <ul className="grid list-disc gap-1 pl-5 text-sm text-muted-foreground">
        <li>Every signing link stops working immediately.</li>
        <li>
          {reached > 0
            ? `${plural(reached, "signer")} who already received it will get an email saying it was voided.`
            : "No signer has received it yet, so no one is emailed."}
        </li>
        <li>Signatures collected so far stay in the audit trail.</li>
      </ul>

      {!stillSent ? (
        <StaleNotice>This NDA is no longer out for signature, so it can&apos;t be voided.</StaleNotice>
      ) : null}

      <div className="grid gap-2">
        <Label htmlFor={reasonId}>Reason (optional)</Label>
        <textarea
          id={reasonId}
          aria-describedby={hintId}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={VOID_REASON_MAX}
          rows={3}
          disabled={submitting || !stillSent}
          placeholder="e.g. The terms changed; a revised NDA is on its way."
          className="w-full min-w-0 resize-none rounded-md border border-input bg-transparent px-2.5 py-2 text-base shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30"
        />
        <p id={hintId} className="text-xs text-muted-foreground">
          Shared with signers in the email that tells them it was voided.
        </p>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={submitting}>
          Cancel
        </Button>
        <Button type="submit" variant="destructive" disabled={submitting || !stillSent}>
          {submitting ? <Spinner aria-hidden data-icon="inline-start" /> : null}
          Void NDA
        </Button>
      </DialogFooter>
    </form>
  )
}

/* ------------------------------------------------------------------ */
/* Archive                                                              */
/* ------------------------------------------------------------------ */

export function NdaTrackingArchiveDialog({
  nda,
  open,
  onOpenChange,
}: {
  nda: NdaDetail
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const navigate = useNavigate()
  const [submitting, setSubmitting] = useState(false)

  async function archive() {
    setSubmitting(true)
    try {
      await deleteNda(nda._id)
      onOpenChange(false)
      toast.success(`${nda.reference} archived`)
      void navigate({ to: "/ndas" })
    } catch (error) {
      toast.error(errorMessage(error, "Failed to archive the NDA"))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Archive This NDA?</DialogTitle>
          <DialogDescription>
            It moves out of your NDA list into Archived. The document, signatures and audit trail are kept,
            and you can restore it at any time.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void archive()} disabled={submitting}>
            {submitting ? <Spinner aria-hidden data-icon="inline-start" /> : null}
            Archive
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/* ------------------------------------------------------------------ */
/* Edit recipient                                                       */
/* ------------------------------------------------------------------ */

export function NdaTrackingEditRecipientDialog({
  nda,
  signer,
  open,
  onOpenChange,
  onUpdated,
}: {
  nda: NdaDetail
  /** Snapshot taken when the dialog opened; seeds the form. */
  signer: NdaSigner | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onUpdated: (nda: NdaDetail) => void
}) {
  const [submitting, setSubmitting] = useState(false)

  async function submit(target: NdaSigner, values: { name: string; email: string }) {
    setSubmitting(true)
    try {
      const { nda: updated, delivery } = await correctNdaSigner(nda._id, target.id, values)
      onUpdated(updated)
      onOpenChange(false)

      const ownFailure = delivery.failed.find((failure) => failure.signerId === target.id)
      const otherFailures = delivery.failed.filter((failure) => failure.signerId !== target.id)
      if (ownFailure) {
        toast.error(
          `Saved, but the signing email to ${values.email} could not be delivered: ${ownFailure.error}. Copy the signing link to share it another way.`
        )
      } else if (delivery.sent.includes(target.id)) {
        toast.success(`Saved. A new signing link was emailed to ${values.email}.`)
      } else {
        toast.success(`Saved. ${values.name} will get the signing email when it's their turn.`)
      }
      if (otherFailures.length > 0) {
        toast.error(
          `The signing email to ${formatNames(otherFailures.map((failure) => failure.name))} could not be delivered.`
        )
      }
    } catch (error) {
      toast.error(errorMessage(error, "Failed to update the recipient"))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogContent>
        {signer ? (
          <EditRecipientForm
            key={signer.id}
            nda={nda}
            initial={signer}
            submitting={submitting}
            onCancel={() => onOpenChange(false)}
            onSubmit={(values) => void submit(signer, values)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function EditRecipientForm({
  nda,
  initial,
  submitting,
  onCancel,
  onSubmit,
}: {
  nda: NdaDetail
  initial: NdaSigner
  submitting: boolean
  onCancel: () => void
  onSubmit: (values: { name: string; email: string }) => void
}) {
  const nameId = useId()
  const nameErrorId = useId()
  const emailId = useId()
  const emailErrorId = useId()
  const [name, setName] = useState(initial.name)
  const [email, setEmail] = useState(initial.email)

  const live = nda.signers.find((candidate) => candidate.id === initial.id) ?? null
  const editable = nda.status === "sent" && live !== null && isOpenSigner(live)
  const theirTurn = live !== null && isSignersTurn(nda, live)

  const trimmedName = name.trim()
  const trimmedEmail = email.trim()
  const nameError = trimmedName === "" ? "Enter the signer's name." : null
  const emailError = !EMAIL_PATTERN.test(trimmedEmail)
    ? "Enter a valid email address."
    : nda.signers.some((other) => other.id !== initial.id && sameEmail(other.email, trimmedEmail))
      ? "Another signer already uses this email address."
      : null
  // Only flag problems in what the user changed, not in the values they started from.
  const showNameError = nameError !== null && name !== initial.name
  const showEmailError = emailError !== null && email !== initial.email
  const unchanged = trimmedName === initial.name && sameEmail(trimmedEmail, initial.email)
  const canSave = editable && !submitting && nameError === null && emailError === null && !unchanged

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (canSave) onSubmit({ name: trimmedName, email: trimmedEmail })
  }

  const staleMessage = !live
    ? "This signer was removed from the NDA while this was open."
    : live.status === "signed"
      ? `${live.name} signed while this was open, so their details can no longer be changed.`
      : live.status === "declined"
        ? `${live.name} declined while this was open, so their details can no longer be changed.`
        : nda.status !== "sent"
          ? "This NDA is no longer out for signature, so recipients can't be changed."
          : null

  return (
    <form onSubmit={handleSubmit} className="grid gap-5">
      <DialogHeader>
        <DialogTitle>Edit Recipient</DialogTitle>
        <DialogDescription>
          Fix a typo or send it to the right person. {initial.name}&apos;s current signing link stops working, and
          a new signature request is emailed to the address below{" "}
          {theirTurn ? "right away" : "when it's their turn to sign"}.
        </DialogDescription>
      </DialogHeader>

      {staleMessage ? <StaleNotice>{staleMessage}</StaleNotice> : null}

      <div className="grid gap-4">
        <div className="grid gap-2">
          <Label htmlFor={nameId}>Full name</Label>
          <Input
            id={nameId}
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={160}
            autoComplete="off"
            disabled={submitting || !editable}
            aria-invalid={showNameError ? true : undefined}
            aria-describedby={showNameError ? nameErrorId : undefined}
          />
          {showNameError ? (
            <p id={nameErrorId} className="text-xs text-destructive">
              {nameError}
            </p>
          ) : null}
        </div>
        <div className="grid gap-2">
          <Label htmlFor={emailId}>Email</Label>
          <Input
            id={emailId}
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="off"
            disabled={submitting || !editable}
            aria-invalid={showEmailError ? true : undefined}
            aria-describedby={showEmailError ? emailErrorId : undefined}
          />
          {showEmailError ? (
            <p id={emailErrorId} className="text-xs text-destructive">
              {emailError}
            </p>
          ) : null}
        </div>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={submitting}>
          Cancel
        </Button>
        <Button type="submit" disabled={!canSave}>
          {submitting ? <Spinner aria-hidden data-icon="inline-start" /> : null}
          {theirTurn ? "Save and Resend" : "Save Changes"}
        </Button>
      </DialogFooter>
    </form>
  )
}
