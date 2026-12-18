import { useState } from "react"
import { toast } from "sonner"

import { NDA_TEXTAREA_CLASS } from "@/components/ndas/nda-new-fields"
import { errorMessage } from "@/components/ndas/nda-new-utils"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { deleteNda, voidNda, type NdaSummary } from "@/lib/ndas"

/** Void an NDA that is out for signature, with an optional reason shown to signers. */
export function NdaListVoidDialog({
  nda,
  onClose,
  onDone,
}: {
  nda: NdaSummary | null
  onClose: () => void
  onDone: () => void
}) {
  return (
    <Dialog open={nda !== null} onOpenChange={(open) => !open && onClose()}>
      {nda ? <VoidDialogContent key={nda._id} nda={nda} onClose={onClose} onDone={onDone} /> : null}
    </Dialog>
  )
}

function VoidDialogContent({
  nda,
  onClose,
  onDone,
}: {
  nda: NdaSummary
  onClose: () => void
  onDone: () => void
}) {
  const [reason, setReason] = useState("")
  const [submitting, setSubmitting] = useState(false)

  async function confirm() {
    setSubmitting(true)
    try {
      await voidNda(nda._id, reason.trim())
      toast.success(`${nda.reference} voided. Signers have been notified.`)
      onDone()
      onClose()
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't void the NDA"))
      setSubmitting(false)
    }
  }

  return (
    <DialogContent
      showCloseButton={false}
      onInteractOutside={(event) => submitting && event.preventDefault()}
      onEscapeKeyDown={(event) => submitting && event.preventDefault()}
    >
      <DialogHeader>
        <DialogTitle>Void This NDA?</DialogTitle>
        <DialogDescription>
          <span className="font-medium text-foreground">{nda.title}</span> will stop accepting signatures and every
          signing link will stop working. Signers are emailed that it was voided. This can't be undone.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor="nda-void-reason" className="text-xs">
          Reason <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <textarea
          id="nda-void-reason"
          rows={3}
          maxLength={500}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="e.g. Terms changed, a new version will follow."
          className={NDA_TEXTAREA_CLASS}
          aria-describedby="nda-void-reason-hint"
        />
        <p id="nda-void-reason-hint" className="text-xs text-muted-foreground">
          Signers see this reason if they open their link.
        </p>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={submitting}>
          Keep NDA
        </Button>
        <Button variant="destructive" onClick={() => void confirm()} disabled={submitting}>
          {submitting ? <Spinner data-icon="inline-start" /> : null}
          Void NDA
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}

/** Permanently delete a draft. Sent NDAs are archived instead and never come through here. */
export function NdaListDeleteDialog({
  nda,
  onClose,
  onDone,
}: {
  nda: NdaSummary | null
  onClose: () => void
  onDone: () => void
}) {
  return (
    <Dialog open={nda !== null} onOpenChange={(open) => !open && onClose()}>
      {nda ? <DeleteDialogContent key={nda._id} nda={nda} onClose={onClose} onDone={onDone} /> : null}
    </Dialog>
  )
}

function DeleteDialogContent({
  nda,
  onClose,
  onDone,
}: {
  nda: NdaSummary
  onClose: () => void
  onDone: () => void
}) {
  const [submitting, setSubmitting] = useState(false)

  async function confirm() {
    setSubmitting(true)
    try {
      const { result } = await deleteNda(nda._id)
      toast.success(result === "deleted" ? "Draft deleted" : `${nda.reference} archived`)
      onDone()
      onClose()
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't delete the draft"))
      setSubmitting(false)
    }
  }

  return (
    <DialogContent
      showCloseButton={false}
      onInteractOutside={(event) => submitting && event.preventDefault()}
      onEscapeKeyDown={(event) => submitting && event.preventDefault()}
    >
      <DialogHeader>
        <DialogTitle>Delete This Draft?</DialogTitle>
        <DialogDescription>
          <span className="font-medium text-foreground">{nda.title}</span> and its document will be permanently
          deleted. This can't be undone.
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={submitting}>
          Cancel
        </Button>
        <Button variant="destructive" onClick={() => void confirm()} disabled={submitting}>
          {submitting ? <Spinner data-icon="inline-start" /> : null}
          Delete Draft
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
