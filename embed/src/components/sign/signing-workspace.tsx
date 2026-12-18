import { type Dispatch, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ArrowDownIcon, CheckIcon, InfoIcon } from "lucide-react"

import {
  declineSigning,
  outcomeUnknown,
  signingDocumentDownloadUrl,
  SigningApiError,
  submitSignature,
  type SigningField,
  type SigningSession,
} from "@/lib/sign-api"

import { DeclineDialog, FinishDialog } from "./action-dialogs"
import { DocumentPane, ZoomControls } from "./document-pane"
import {
  type AdoptedMark,
  buildSubmitPayload,
  fieldValue,
  isFieldComplete,
  isFieldUnprintable,
  type MarkKind,
  markKind,
  type SigningDraft,
} from "./draft"
import { PageFields } from "./field-overlay"
import {
  describeError,
  fieldLabel,
  firstName,
  formatSigningDate,
  isMarkField,
  isSigningSession,
  isTextField,
  needsAction,
  sortFields,
} from "./format"
import { OtherActionsMenu, SignHeader } from "./sign-header"
import { SignatureDialog } from "./signature-dialog"
import { TextFieldDialog } from "./text-field-dialog"
import { SecuredNote, SignButton } from "./ui"

interface SigningWorkspaceProps {
  token: string
  session: SigningSession
  draft: SigningDraft
  setDraft: Dispatch<SetStateAction<SigningDraft>>
  onSessionChange: (session: SigningSession) => void
  /** Reads the session again and shows whatever changed; null when it couldn't be read. */
  refreshSession: () => Promise<SigningSession | null>
}

interface Toast {
  id: number
  text: string
  tone: "info" | "warning"
}

function describeField(field: SigningField): string {
  const page = `page ${field.page + 1}`
  if (field.type === "signature") return `your signature on ${page}`
  if (field.type === "initials") return `your initials on ${page}`
  return `"${fieldLabel(field)}" on ${page}`
}

function progressMessage(lead: string, remaining: number): string {
  if (remaining === 0) return `${lead}. Everything required is done. Select Finish to sign.`
  return `${lead}. ${remaining} required field${remaining === 1 ? "" : "s"} left.`
}

/**
 * The text field a refusal from the server is about. Its messages quote the
 * field's label or the value itself, as in: Fill in "Company" before finishing.
 */
function fieldNamedIn(message: string, fields: SigningField[], draft: SigningDraft): SigningField | null {
  const quotes = (text: string) => text !== "" && (message.includes(`"${text}"`) || message.includes(`“${text}”`))
  const textFields = fields.filter(isTextField)
  const named = textFields.filter((field) => quotes(field.label) || quotes(fieldLabel(field)))
  return (
    named.find((field) => isFieldUnprintable(field, draft)) ??
    named[0] ??
    textFields.find((field) => quotes(fieldValue(field, draft).trim())) ??
    null
  )
}

/** Today's date as the server will stamp it, kept current past midnight and while the tab sleeps. */
function useSigningDate(): string {
  const [today, setToday] = useState(() => formatSigningDate(new Date()))
  useEffect(() => {
    let timer = 0
    const update = () => {
      const now = new Date()
      setToday(formatSigningDate(now))
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
      window.clearTimeout(timer)
      timer = window.setTimeout(update, midnight.getTime() - now.getTime() + 1000)
    }
    update()
    document.addEventListener("visibilitychange", update)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", update)
    }
  }, [])
  return today
}

export function SigningWorkspace({ token, session, draft, setDraft, onSessionChange, refreshSession }: SigningWorkspaceProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const toastSeq = useRef(0)
  const busyRef = useRef(false)
  const [zoom, setZoom] = useState(1)
  const [docReady, setDocReady] = useState(false)
  const today = useSigningDate()
  const [highlightId, setHighlightId] = useState<string | null>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const [toast, setToast] = useState<Toast | null>(null)
  const [markDialog, setMarkDialog] = useState<{ open: boolean; kind: MarkKind; applyTo: string | null }>({
    open: false,
    kind: "signature",
    applyTo: null,
  })
  const [editing, setEditing] = useState<{ field: SigningField; error: string | null } | null>(null)
  const [finishOpen, setFinishOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [declineOpen, setDeclineOpen] = useState(false)
  const [declining, setDeclining] = useState(false)
  const [declineError, setDeclineError] = useState<string | null>(null)

  const fields = useMemo(() => sortFields(session.fields), [session.fields])
  const fieldsByPage = useMemo(() => {
    const byPage = new Map<number, SigningField[]>()
    for (const field of fields) byPage.set(field.page, [...(byPage.get(field.page) ?? []), field])
    return byPage
  }, [fields])
  const actionFields = useMemo(() => fields.filter(needsAction), [fields])
  // Everything that stands between the signer and Finish, in document order.
  // An optional field joins when its value can't be printed: the server would
  // refuse it, so it has to be changed or cleared first.
  const pending = fields.filter(
    (field) => (needsAction(field) && !isFieldComplete(field, draft)) || isFieldUnprintable(field, draft)
  )
  const total = actionFields.length
  const doneCount = actionFields.filter((field) => isFieldComplete(field, draft)).length
  const allDone = pending.length === 0
  const hasSignatureFields = fields.some((field) => field.type === "signature")
  const hasInitialsFields = fields.some((field) => field.type === "initials")
  const senderName = session.sender.name || session.organization.name

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 5000)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (!highlightId) return
    const timer = window.setTimeout(() => setHighlightId(null), 3600)
    return () => window.clearTimeout(timer)
  }, [highlightId])

  const announce = useCallback((text: string, tone: Toast["tone"] = "info") => {
    toastSeq.current += 1
    setToast({ id: toastSeq.current, text, tone })
  }, [])

  const fieldElement = useCallback(
    (id: string) => scrollRef.current?.querySelector<HTMLElement>(`[data-field-id="${CSS.escape(id)}"]`) ?? null,
    []
  )

  const goToField = useCallback(
    (field: SigningField) => {
      const root = scrollRef.current
      const element = fieldElement(field.id)
      if (!root || !element) return
      const rootRect = root.getBoundingClientRect()
      const rect = element.getBoundingClientRect()
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      root.scrollTo({
        top: root.scrollTop + rect.top - rootRect.top - root.clientHeight * 0.38 + rect.height / 2,
        left: root.scrollLeft + rect.left - rootRect.left - root.clientWidth / 2 + rect.width / 2,
        behavior: reduceMotion ? "auto" : "smooth",
      })
      element.focus({ preventScroll: true })
      setCursor(field.id)
      // Clearing first restarts the pulse when the same field is targeted twice.
      setHighlightId(null)
      window.setTimeout(() => setHighlightId(field.id), 40)
    },
    [fieldElement]
  )

  /** The remaining-count announcement after `field` becomes complete. */
  function remainingAfter(field: SigningField): number {
    return pending.filter((candidate) => candidate.id !== field.id).length
  }

  function openMarkDialog(kind: MarkKind, applyTo: string | null) {
    setMarkDialog({ open: true, kind, applyTo })
  }

  function activateField(field: SigningField) {
    setCursor(field.id)
    // Safari does not focus buttons on click; focusing explicitly lets dialogs
    // hand focus back to the field when they close.
    fieldElement(field.id)?.focus({ preventScroll: true })

    if (field.type === "date") {
      announce("The date is filled in automatically when you finish.")
      return
    }
    if (isMarkField(field)) {
      const kind = markKind(field)
      if (!draft[kind]) {
        openMarkDialog(kind, field.id)
        return
      }
      if (!draft.applied[field.id]) {
        setDraft((current) => ({ ...current, applied: { ...current.applied, [field.id]: true } }))
        announce(progressMessage(kind === "signature" ? "Signed" : "Initialed", remainingAfter(field)))
        return
      }
      openMarkDialog(kind, null)
      return
    }
    setEditing({ field, error: null })
  }

  function adoptMark(mark: AdoptedMark) {
    const { kind, applyTo } = markDialog
    const replacing = Boolean(draft[kind])
    setDraft((current) => ({
      ...current,
      [kind]: mark,
      applied: applyTo ? { ...current.applied, [applyTo]: true } : current.applied,
    }))
    setMarkDialog((current) => ({ ...current, open: false }))
    const noun = kind === "signature" ? "Signature" : "Initials"
    const target = applyTo ? fields.find((field) => field.id === applyTo) : null
    if (target) {
      announce(progressMessage(`${noun} adopted and applied`, remainingAfter(target)))
    } else {
      announce(replacing ? `${noun} updated everywhere you've ${kind === "signature" ? "signed" : "initialed"}.` : `${noun} adopted.`)
    }
  }

  function saveText(value: string) {
    const field = editing?.field
    if (!field) return
    setDraft((current) => ({ ...current, values: { ...current.values, [field.id]: value } }))
    setEditing(null)
    if (needsAction(field) && value.trim()) announce(progressMessage("Saved", remainingAfter(field)))
  }

  function handleNext() {
    if (pending.length === 0) return
    const cursorIndex = cursor ? fields.findIndex((field) => field.id === cursor) : -1
    const target = pending.find((field) => fields.indexOf(field) > cursorIndex) ?? pending[0]
    goToField(target)
  }

  function handleFinish() {
    if (pending.length > 0) {
      const first = pending[0]
      goToField(first)
      if (isFieldUnprintable(first, draft)) {
        announce(
          `"${fieldLabel(first)}" on page ${first.page + 1} has letters the signed document can't show. Change it to Latin letters${first.required ? "" : " or clear it"}.`,
          "warning"
        )
      } else {
        announce(
          pending.length === 1
            ? `To finish, complete ${describeField(first)}.`
            : `${pending.length} required fields are left. Start with ${describeField(first)}.`,
          "warning"
        )
      }
      return
    }
    setSubmitError(null)
    setFinishOpen(true)
  }

  /**
   * After a request fails, finds out where things stand before anything is
   * enabled again. "moved" means the session has moved on (signed, declined,
   * voided, expired, or the link no longer works) and the page already shows
   * it; "unknown" means the session couldn't be read either.
   */
  async function settleFailure(error: unknown): Promise<"moved" | "unchanged" | "unknown"> {
    // A 404 has already replaced this page with the invalid-link screen.
    if (error instanceof SigningApiError && error.status === 404) return "moved"
    const latest = await refreshSession()
    if (!latest) return "unknown"
    return latest.state !== "ready" ? "moved" : "unchanged"
  }

  async function submit() {
    if (busyRef.current) return
    busyRef.current = true
    setSubmitting(true)
    setSubmitError(null)
    try {
      const next = await submitSignature(token, buildSubmitPayload(fields, draft))
      // A reply without a session leaves the outcome unknown, like a dropped connection.
      if (!isSigningSession(next)) throw new Error("We couldn't confirm your signature. Please try again.")
      onSessionChange(next)
    } catch (err) {
      // Refused for a value the signed copy can't use: take the signer to it.
      const field = err instanceof SigningApiError && err.status === 400 ? fieldNamedIn(err.message, fields, draft) : null
      if (field) {
        setFinishOpen(false)
        const message = err instanceof Error ? err.message : null
        // Once the Finish sheet has gone, so the field keeps focus for the text sheet to return to.
        window.setTimeout(() => {
          goToField(field)
          setEditing({ field, error: message })
        }, 260)
        return
      }
      // The signature may have landed before the connection dropped or the
      // server failed, and the document may have been voided meanwhile. Finish
      // stays locked until the session says which.
      const outcome = await settleFailure(err)
      if (outcome === "moved") return
      if (outcome === "unknown" && outcomeUnknown(err)) {
        setSubmitError(
          "We couldn't reach the server to confirm your signature. Check your connection and select Try again. If it already went through, you'll see that instead."
        )
      } else {
        setSubmitError(describeError(err, "We couldn't submit your signature. Please try again."))
      }
    } finally {
      busyRef.current = false
      setSubmitting(false)
    }
  }

  async function decline(reason: string) {
    if (busyRef.current) return
    busyRef.current = true
    setDeclining(true)
    setDeclineError(null)
    try {
      const next = await declineSigning(token, reason)
      if (!isSigningSession(next)) throw new Error("We couldn't confirm that you declined. Please try again.")
      onSessionChange(next)
    } catch (err) {
      if ((await settleFailure(err)) === "moved") return
      setDeclineError(describeError(err, "We couldn't decline this document. Please try again."))
    } finally {
      busyRef.current = false
      setDeclining(false)
    }
  }

  const handleLoaded = useCallback(() => setDocReady(true), [])
  const name = firstName(session.signer.name)
  const progress = total === 0 ? 100 : Math.round((doneCount / total) * 100)

  const intro = (
    <div className="mx-auto w-full max-w-[880px] px-2 pt-2 sm:px-7 sm:pt-6">
      <p className="flex items-start gap-2.5 rounded-2xl bg-white/85 px-4 py-3 text-sm leading-relaxed text-stone-600 ring-1 ring-stone-900/5">
        <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-(--sign-accent-text)" />
        <span>
          {name ? `Hi ${name}, please` : "Please"} review the document
          {total > 0
            ? " and complete the highlighted fields. Select Start to jump to the first one, and Finish when you're done."
            : ", then select Finish to sign."}
        </span>
      </p>
    </div>
  )

  return (
    <div className="flex h-full flex-col">
      <SignHeader
        session={session}
        actions={
          <>
            <ZoomControls zoom={zoom} onZoom={setZoom} />
            <OtherActionsMenu
              downloadUrl={signingDocumentDownloadUrl(token)}
              canChangeSignature={hasSignatureFields && Boolean(draft.signature)}
              canChangeInitials={hasInitialsFields && Boolean(draft.initials)}
              onChangeSignature={() => openMarkDialog("signature", null)}
              onChangeInitials={() => openMarkDialog("initials", null)}
              onDecline={() => {
                setDeclineError(null)
                setDeclineOpen(true)
              }}
            />
          </>
        }
      />

      <DocumentPane
        token={token}
        version={session.documentVersion}
        label={`${session.nda.title}, document to sign`}
        zoom={zoom}
        scrollRef={scrollRef}
        onLoaded={handleLoaded}
        leading={intro}
        trailing={<SecuredNote className="pb-6" />}
        renderPageOverlay={(pageIndex, pageSize) => (
          <PageFields
            fields={fieldsByPage.get(pageIndex) ?? []}
            pageSize={pageSize}
            draft={draft}
            today={today}
            highlightId={highlightId}
            onActivate={activateField}
          />
        )}
      />

      <div className="relative z-20 shrink-0 border-t border-stone-200/80 bg-white pt-3 pr-[max(0.75rem,env(safe-area-inset-right))] pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] shadow-[0_-10px_30px_-20px_rgb(28_25_23/0.25)] sm:pr-[max(1.25rem,env(safe-area-inset-right))] sm:pl-[max(1.25rem,env(safe-area-inset-left))]">
        {toast ? (
          <div aria-hidden className="pointer-events-none absolute inset-x-3 bottom-full mb-3 flex justify-center">
            <p
              key={toast.id}
              className={`sign-toast max-w-md rounded-2xl px-4 py-2.5 text-center text-sm font-medium shadow-lg ${
                toast.tone === "warning"
                  ? "bg-amber-50 text-amber-900 shadow-amber-900/10 ring-1 ring-amber-600/20"
                  : "bg-stone-900 text-white shadow-stone-900/20"
              }`}
            >
              {toast.text}
            </p>
          </div>
        ) : null}
        <div className="mx-auto flex max-w-3xl items-center gap-2 sm:gap-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm text-stone-600">
              {total === 0 ? (
                "Nothing to fill in"
              ) : allDone ? (
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                  <CheckIcon aria-hidden className="size-4" strokeWidth={2.5} />
                  Ready to finish
                </span>
              ) : (
                <>
                  <span className="font-semibold text-stone-900 tabular-nums">
                    {doneCount} of {total}
                  </span>{" "}
                  required field{total === 1 ? "" : "s"}
                </>
              )}
            </p>
            <div
              role="progressbar"
              aria-label="Required fields completed"
              aria-valuemin={0}
              aria-valuemax={Math.max(total, 1)}
              aria-valuenow={total === 0 ? 1 : doneCount}
              aria-valuetext={total === 0 ? "No fields to complete" : `${doneCount} of ${total} required fields complete`}
              className="mt-1.5 h-1.5 max-w-64 overflow-hidden rounded-full bg-stone-100"
            >
              <div
                className={`h-full rounded-full transition-[width] duration-500 ease-out motion-reduce:transition-none ${
                  allDone ? "bg-emerald-500" : "bg-(--sign-accent-text)"
                }`}
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
          {!allDone ? (
            <SignButton onClick={handleNext} disabled={!docReady} className="max-sm:px-3.5">
              {cursor ? "Next" : "Start"}
              <ArrowDownIcon aria-hidden />
            </SignButton>
          ) : null}
          <SignButton
            variant={allDone ? "primary" : "secondary"}
            onClick={handleFinish}
            disabled={!docReady}
            className={allDone ? "px-6" : "max-sm:px-3.5"}
          >
            Finish
          </SignButton>
        </div>
      </div>

      <div role="status" aria-live="polite" className="sr-only">
        {toast?.text ?? ""}
      </div>

      <SignatureDialog
        open={markDialog.open}
        onOpenChange={(open) => setMarkDialog((current) => ({ ...current, open }))}
        kind={markDialog.kind}
        signerName={session.signer.name}
        current={draft[markDialog.kind]}
        applying={Boolean(markDialog.applyTo)}
        onAdopt={adoptMark}
      />
      <TextFieldDialog
        field={editing?.field ?? null}
        value={editing ? fieldValue(editing.field, draft) : ""}
        error={editing?.error ?? null}
        onOpenChange={(open) => {
          if (!open) setEditing(null)
        }}
        onSave={saveText}
      />
      <FinishDialog
        open={finishOpen}
        onOpenChange={setFinishOpen}
        session={session}
        draft={draft}
        submitting={submitting}
        error={submitError}
        onConfirm={() => void submit()}
      />
      <DeclineDialog
        open={declineOpen}
        onOpenChange={setDeclineOpen}
        senderName={senderName}
        busy={declining}
        error={declineError}
        onConfirm={(reason) => void decline(reason)}
      />
    </div>
  )
}
