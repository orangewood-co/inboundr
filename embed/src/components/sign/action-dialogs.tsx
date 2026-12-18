import { useRef, useState } from "react"
import { BanIcon, CheckIcon } from "lucide-react"

import { Label } from "@/components/ui/label"
import type { SigningSession } from "@/lib/sign-api"

import type { SigningDraft } from "./draft"
import { Sheet, SheetBody, SheetFooter } from "./sheet"
import { SignButton, Spinner } from "./ui"

interface FinishDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  session: SigningSession
  draft: SigningDraft
  submitting: boolean
  error: string | null
  onConfirm: () => void
}

export function FinishDialog({ open, onOpenChange, session, draft, submitting, error, onConfirm }: FinishDialogProps) {
  const confirmRef = useRef<HTMLButtonElement>(null)
  const { signer, nda } = session
  const hasSignature = session.fields.some((field) => field.type === "signature")
  const hasInitials = session.fields.some((field) => field.type === "initials")
  const hasDate = session.fields.some((field) => field.type === "date")

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      dismissible={!submitting}
      size="sm"
      initialFocusRef={confirmRef}
      title="Finish signing"
      description={`You're signing as ${signer.name} (${signer.email}).`}
    >
      <SheetBody className="grid gap-4">
        {(hasSignature && draft.signature) || (hasInitials && draft.initials) ? (
          <div className="flex items-stretch gap-3">
            {hasSignature && draft.signature ? (
              <MarkPreview label="Signature" src={draft.signature.image.dataUrl} wide />
            ) : null}
            {hasInitials && draft.initials ? <MarkPreview label="Initials" src={draft.initials.image.dataUrl} /> : null}
          </div>
        ) : null}
        <p className="text-sm leading-relaxed text-stone-600">
          By selecting <span className="font-semibold text-stone-900">Finish</span>, you are signing{" "}
          <span className="font-semibold text-stone-900">{nda.title}</span> electronically. You agree that your
          electronic signature is the legal equivalent of your handwritten signature.
          {hasDate ? " Date fields will show today's date." : ""}
        </p>
      </SheetBody>
      <SheetFooter>
        {error ? (
          <p role="alert" className="mb-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        ) : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <SignButton variant="secondary" onClick={() => onOpenChange(false)} disabled={submitting}>
            Back to document
          </SignButton>
          <SignButton ref={confirmRef} onClick={onConfirm} disabled={submitting} aria-busy={submitting}>
            {submitting ? <Spinner /> : <CheckIcon aria-hidden />}
            {submitting ? "Signing…" : error ? "Try again" : "Finish"}
          </SignButton>
        </div>
      </SheetFooter>
    </Sheet>
  )
}

function MarkPreview({ label, src, wide = false }: { label: string; src: string; wide?: boolean }) {
  return (
    <figure
      className={`flex min-w-0 flex-col rounded-2xl border border-stone-200 bg-stone-50/60 px-3 pt-2 pb-2.5 ${wide ? "flex-[2]" : "flex-1"}`}
    >
      <figcaption className="text-[11px] font-semibold tracking-wide text-stone-500 uppercase">{label}</figcaption>
      <img src={src} alt={`Your adopted ${label.toLowerCase()}`} className="mt-1 h-14 w-full object-contain object-left" />
    </figure>
  )
}

interface DeclineDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  senderName: string
  busy: boolean
  error: string | null
  onConfirm: (reason: string) => void
}

export function DeclineDialog({ open, onOpenChange, senderName, busy, error, onConfirm }: DeclineDialogProps) {
  const [reason, setReason] = useState("")
  // Start on the safe choice rather than the reason box, which would also
  // pop the keyboard over the explanation on phones.
  const keepRef = useRef<HTMLButtonElement>(null)

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      dismissible={!busy}
      size="sm"
      initialFocusRef={keepRef}
      title="Decline to sign?"
      description={`${senderName} will be notified, and this document can no longer be completed by anyone. This can't be undone.`}
    >
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy) onConfirm(reason.trim())
        }}
      >
        <SheetBody className="grid gap-1.5 pb-4">
          <Label htmlFor="sign-decline-reason">Reason (optional)</Label>
          <textarea
            id="sign-decline-reason"
            value={reason}
            maxLength={1000}
            rows={4}
            placeholder={`Let ${senderName} know why you're declining`}
            onChange={(event) => setReason(event.target.value)}
            className="w-full resize-none rounded-xl border border-stone-300/80 bg-white px-3.5 py-3 text-base text-stone-900 outline-none transition placeholder:text-stone-400 focus-visible:border-stone-400 focus-visible:ring-4 focus-visible:ring-stone-900/5"
          />
        </SheetBody>
        <SheetFooter>
          {error ? (
            <p role="alert" className="mb-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          ) : null}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <SignButton ref={keepRef} variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
              Keep reviewing
            </SignButton>
            <SignButton type="submit" variant="danger" disabled={busy}>
              {busy ? <Spinner /> : <BanIcon aria-hidden />}
              Decline to sign
            </SignButton>
          </div>
        </SheetFooter>
      </form>
    </Sheet>
  )
}
