import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react"
import { useBlocker, useNavigate } from "@tanstack/react-router"
import {
  CircleAlertIcon,
  CloudAlertIcon,
  CloudCheckIcon,
  CopyIcon,
  PanelLeftIcon,
  PencilIcon,
  SendIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from "lucide-react"
import { toast } from "sonner"

import { NdaStatusBadge } from "@/components/ndas/nda-badges"
import { NdaUnsavedChangesDialog } from "@/components/ndas/nda-new-fields"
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
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { useSession } from "@/lib/auth-client"
import {
  NDA_FIELD_META,
  NDA_MAX_SIGNERS,
  deleteNda,
  ndaSignerColor,
  sendNda,
  type NdaField,
  type NdaFieldType,
} from "@/lib/ndas"
import type { NdaViewProps } from "@/pages/nda-detail-page"

import { NdaFieldInspector } from "./nda-field-inspector"
import { NdaFieldPalette } from "./nda-field-palette"
import { NdaPrepareCanvas } from "./nda-prepare-canvas"
import { useNdaSaveQueue, type NdaSaveState } from "./nda-prepare-save-queue"
import {
  NdaPrepareSendDialog,
  type NdaDeliverySettings,
} from "./nda-prepare-send-dialog"
import { NdaPrepareSigners } from "./nda-prepare-signers"
import {
  NDA_MAX_FIELDS,
  clamp,
  countFieldsBySigner,
  createField,
  duplicateField,
  emptySigner,
  fieldLabel,
  findSendIssues,
  findVisibleElement,
  isEditableTarget,
  normalizeEmail,
  serializeFields,
  serializeSigners,
  signerLabel,
  toDraftSigners,
  visiblePageCenter,
  type DraftSigner,
  type PageSize,
  type SendIssue,
} from "./nda-prepare-utils"

/** Width/height of a typical portrait page, used until pdf.js reports real sizes. */
const FALLBACK_PAGE_ASPECT = 210 / 297
const NUDGE_STEP = 0.002
const NUDGE_STEP_LARGE = 0.01
const WIDE_LAYOUT_QUERY = "(min-width: 1024px)"

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

const listFormat = new Intl.ListFormat("en", {
  style: "long",
  type: "conjunction",
})

function focusField(id: string, scroll: "center" | "none" = "none") {
  requestAnimationFrame(() => {
    const element = document.querySelector<HTMLElement>(
      `[data-nda-field="${id}"]`
    )
    if (!element) return
    if (scroll === "center")
      element.scrollIntoView({ block: "center", behavior: "smooth" })
    element.focus({ preventScroll: scroll === "center" })
  })
}

/**
 * The "prepare and send" editor for a draft NDA: manage signers, place
 * signature fields on the PDF, then send. Signers and fields live in local
 * state and autosave through a serialized queue; server responses never
 * overwrite them, so nothing the user is doing gets clobbered. If the draft
 * changed elsewhere the server refuses the save (409) and the editor is
 * rebuilt from the server's copy.
 */
export function NdaPrepareView({
  nda,
  onNdaChange,
  reload,
  reset,
}: NdaViewProps) {
  const navigate = useNavigate()
  const { data: session } = useSession()

  const [title, setTitle] = useState(nda.title)
  const { queue, state: saveState } = useNdaSaveQueue(nda, title, onNdaChange)
  const [signers, setSigners] = useState<DraftSigner[]>(() =>
    toDraftSigners(nda.signers)
  )
  const [fields, setFields] = useState<NdaField[]>(nda.fields)
  const [activeSignerId, setActiveSignerId] = useState<string | null>(null)
  const [selectedFieldId, setSelectedFieldId] = useState<string | null>(null)
  const [placingType, setPlacingType] = useState<NdaFieldType | null>(null)
  const [pageSizes, setPageSizes] = useState<PageSize[] | null>(null)
  const [showIssues, setShowIssues] = useState(false)
  const [panelOpen, setPanelOpen] = useState(false)
  const [sendOpen, setSendOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [leaving, setLeaving] = useState(false)

  const editableSigners = nda.source === "upload"
  // The server counted pages with a different PDF library than the viewer and
  // rejects fields past its own count, which is the one that matters.
  const fieldPageLimit =
    nda.document.pageCount || nda.pageCount || Number.POSITIVE_INFINITY
  const activeIndex = signers.findIndex(
    (signer) => signer.id === activeSignerId
  )
  const activeSigner = signers[activeIndex >= 0 ? activeIndex : 0] ?? null
  const activeColor = ndaSignerColor(activeIndex >= 0 ? activeIndex : 0)
  const effectivePlacing = activeSigner ? placingType : null
  const selectedField =
    fields.find((field) => field.id === selectedFieldId) ?? null

  const signerColors = useMemo(
    () =>
      new Map(
        signers.map((signer, index) => [signer.id, ndaSignerColor(index)])
      ),
    [signers]
  )
  const signerNames = useMemo(
    () =>
      new Map(
        signers.map((signer, index) => [signer.id, signerLabel(signer, index)])
      ),
    [signers]
  )
  const fieldCounts = useMemo(() => countFieldsBySigner(fields), [fields])
  const issues = useMemo(
    () => findSendIssues(signers, fields, nda.source),
    [signers, fields, nda.source]
  )

  // Every local change to signers or fields is queued as a whole-list PATCH.
  const lastSigners = useRef(signers)
  useEffect(() => {
    if (lastSigners.current === signers) return
    lastSigners.current = signers
    queue.schedule({ signers: serializeSigners(signers) })
  }, [queue, signers])

  const lastFields = useRef(fields)
  useEffect(() => {
    if (lastFields.current === fields) return
    lastFields.current = fields
    queue.schedule({ fields: serializeFields(fields) })
  }, [queue, fields])

  function pageAspect(page: number): number {
    const size = pageSizes?.[page]
    return size ? size.width / size.height : FALLBACK_PAGE_ASPECT
  }

  /* ------------------------------- fields -------------------------------- */

  function placeField(
    type: NdaFieldType,
    page: number,
    centerX: number,
    centerY: number
  ): NdaField | null {
    if (!activeSigner) {
      toast.error("Add a signer before placing fields.")
      return null
    }
    if (fields.length >= NDA_MAX_FIELDS) {
      toast.error(`An NDA can have at most ${NDA_MAX_FIELDS} fields.`)
      return null
    }
    if (page >= fieldPageLimit) {
      toast.error(`Fields can't be placed on page ${page + 1}.`)
      return null
    }
    const field = createField(type, activeSigner.id, page, centerX, centerY)
    setFields((current) => [...current, field])
    setSelectedFieldId(field.id)
    setPlacingType(null)
    return field
  }

  function quickPlaceField(type: NdaFieldType) {
    const point = visiblePageCenter()
    if (!point) {
      toast.error(
        pageSizes
          ? "Scroll to a page that can hold fields, then try again."
          : "Wait for the document to load, then try again."
      )
      return
    }
    const field = placeField(type, point.page, point.x, point.y)
    if (!field) return
    setPanelOpen(false)
    focusField(field.id)
  }

  const updateField = useCallback((id: string, patch: Partial<NdaField>) => {
    setFields((current) =>
      current.map((field) => (field.id === id ? { ...field, ...patch } : field))
    )
  }, [])

  const commitFieldGeometry = useCallback((next: NdaField) => {
    setFields((current) =>
      current.map((field) =>
        field.id === next.id
          ? {
              ...field,
              page: next.page,
              x: next.x,
              y: next.y,
              width: next.width,
              height: next.height,
            }
          : field
      )
    )
  }, [])

  const removeField = useCallback((id: string) => {
    setFields((current) => current.filter((field) => field.id !== id))
    setSelectedFieldId((current) => (current === id ? null : current))
  }, [])

  function duplicateById(id: string) {
    const field = fields.find((entry) => entry.id === id)
    if (!field) return
    if (fields.length >= NDA_MAX_FIELDS) {
      toast.error(`An NDA can have at most ${NDA_MAX_FIELDS} fields.`)
      return
    }
    const copy = duplicateField(field, pageAspect(field.page))
    setFields((current) => [...current, copy])
    setSelectedFieldId(copy.id)
  }

  function nudgeField(field: NdaField, dx: number, dy: number, large: boolean) {
    const step = large ? NUDGE_STEP_LARGE : NUDGE_STEP
    // y is a fraction of the page height, so scale it to move the same distance on screen.
    updateField(field.id, {
      x: clamp(field.x + dx * step, 0, 1 - field.width),
      y: clamp(
        field.y + dy * step * pageAspect(field.page),
        0,
        1 - field.height
      ),
    })
  }

  function armPlacing(type: NdaFieldType | null) {
    setPlacingType(type)
    if (type) {
      setSelectedFieldId(null)
      setPanelOpen(false)
    }
  }

  function showSignerFields(signerId: string) {
    const first = fields
      .filter((field) => field.signerId === signerId)
      .sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x)[0]
    if (!first) return
    setPanelOpen(false)
    setSelectedFieldId(first.id)
    focusField(first.id, "center")
  }

  /* ------------------------------- signers ------------------------------- */

  const sessionUser = session?.user ?? null
  const myEmail = normalizeEmail(sessionUser?.email ?? "")
  const blankSigner = signers.find(
    (signer) => !signer.name.trim() && !signer.email.trim()
  )
  const canAddMyself =
    editableSigners &&
    myEmail !== "" &&
    !signers.some((signer) => normalizeEmail(signer.email) === myEmail) &&
    (blankSigner !== undefined || signers.length < NDA_MAX_SIGNERS)

  function updateSigner(id: string, patch: Partial<DraftSigner>) {
    setSigners((current) =>
      current.map((signer) =>
        signer.id === id ? { ...signer, ...patch } : signer
      )
    )
  }

  function addSigner(patch?: Partial<DraftSigner>) {
    if (signers.length >= NDA_MAX_SIGNERS) return
    const signer = emptySigner(patch)
    setSigners((current) => [...current, signer])
    setActiveSignerId(signer.id)
    requestAnimationFrame(() => {
      // A prefilled signer ("Add Myself") only needs to come into view; a blank one gets typed into.
      if (patch?.email)
        findVisibleElement(`[data-nda-signer="${signer.id}"]`)?.scrollIntoView({
          block: "nearest",
        })
      else findVisibleElement(`[data-nda-signer-name="${signer.id}"]`)?.focus()
    })
  }

  function addMyself() {
    if (!sessionUser || !canAddMyself) return
    const details = { name: sessionUser.name ?? "", email: sessionUser.email }
    if (blankSigner) {
      updateSigner(blankSigner.id, details)
      setActiveSignerId(blankSigner.id)
      return
    }
    addSigner(details)
  }

  function moveSigner(id: string, direction: -1 | 1) {
    setSigners((current) => {
      const index = current.findIndex((signer) => signer.id === id)
      const target = index + direction
      if (index < 0 || target < 0 || target >= current.length) return current
      const next = [...current]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  function removeSigner(id: string) {
    // Both lists change in one commit, so they go out in a single PATCH.
    setSigners((current) => current.filter((signer) => signer.id !== id))
    setFields((current) =>
      current.some((field) => field.signerId === id)
        ? current.filter((field) => field.signerId !== id)
        : current
    )
  }

  /* ------------------------------ keyboard ------------------------------- */

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      sendOpen ||
      deleteOpen ||
      isEditableTarget(event.target)
    )
      return
    const target = event.target instanceof Element ? event.target : null
    if (
      target?.closest(
        '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
      )
    )
      return

    if (event.key === "Escape") {
      if (placingType) setPlacingType(null)
      else if (selectedFieldId) setSelectedFieldId(null)
      return
    }

    // Field shortcuts only apply while focus is on the canvas (or nowhere in particular).
    const onCanvas =
      !target ||
      target === document.body ||
      target.closest("[data-nda-canvas]") !== null
    if (!onCanvas || !selectedField) return

    const key = event.key
    if (key === "Delete" || key === "Backspace") {
      event.preventDefault()
      removeField(selectedField.id)
    } else if ((event.metaKey || event.ctrlKey) && key.toLowerCase() === "d") {
      event.preventDefault()
      duplicateById(selectedField.id)
    } else if (
      key === "ArrowLeft" ||
      key === "ArrowRight" ||
      key === "ArrowUp" ||
      key === "ArrowDown"
    ) {
      event.preventDefault()
      const dx = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : 0
      const dy = key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0
      nudgeField(selectedField, dx, dy, event.shiftKey)
    }
  })

  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKeyDown(event)
    window.addEventListener("keydown", listener)
    return () => window.removeEventListener("keydown", listener)
  }, [])

  /* ------------------------------- actions ------------------------------- */

  function commitTitle(next: string) {
    setTitle(next)
    queue.schedule({ title: next }, 0)
  }

  function retrySave() {
    queue.flush().catch(() => undefined)
  }

  /** After the server refused an edit: drop local changes and start over from its copy. */
  function reloadDraft() {
    queue.discard()
    void reset()
  }

  // A save or send found the draft changed elsewhere, sent, or deleted. The
  // queue has already dropped unsent edits; rebuild from the server's copy
  // (or leave) and say what happened.
  const handleQueueStopped = useEffectEvent(
    async (status: "conflict" | "gone") => {
      const sending = sendOpen
      if (status === "gone") {
        toast.error("This draft no longer exists", {
          description: sending
            ? "It was deleted in another tab or by someone else, so it wasn't sent."
            : "It was deleted in another tab or by someone else, so your latest edits couldn't be saved.",
        })
        void navigate({ to: "/ndas" })
        return
      }
      const lostEdits = queue.dropped
      const fresh = await reset()
      if (!fresh) {
        toast.error("This NDA was changed elsewhere", {
          description: lostEdits
            ? "Your unsaved edits were discarded, and the latest version couldn't be loaded."
            : "The latest version couldn't be loaded.",
        })
      } else if (fresh.status !== "draft") {
        toast.warning("This NDA has already been sent", {
          description: lostEdits
            ? "It was sent from another tab or by someone else, so your unsaved edits were discarded."
            : "It was sent from another tab or by someone else, so it can't be edited anymore.",
          duration: 20_000,
        })
      } else {
        toast.warning("This draft was changed elsewhere", {
          description: sending
            ? `It was edited in another tab or by someone else, so it wasn't sent${lostEdits ? " and your unsaved edits were discarded" : ""}. The latest version is now loaded. Review it, then send it again.`
            : "It was edited in another tab or by someone else. The latest version is now loaded, and your unsaved edits were discarded.",
          duration: 20_000,
        })
      }
    }
  )

  useEffect(() => {
    const status = saveState.status
    if (status === "conflict" || status === "gone")
      void handleQueueStopped(status)
  }, [saveState.status])

  // Edits that failed to save would be lost by leaving; reload and tab close
  // are covered by the queue's own beforeunload prompt.
  const leaveBlocker = useBlocker({
    shouldBlockFn: () => queue.hasFailedChanges,
    enableBeforeUnload: false,
    withResolver: true,
  })

  function revealIssue(issue: SendIssue) {
    const wide = window.matchMedia(WIDE_LAYOUT_QUERY).matches
    if (!wide) setPanelOpen(true)
    if (!issue.signerId) {
      if (editableSigners)
        window.setTimeout(
          () => findVisibleElement("[data-nda-add-signer]")?.focus(),
          wide ? 0 : 250
        )
      return
    }
    const signerId = issue.signerId
    setActiveSignerId(signerId)
    // The sheet needs a moment to mount on narrow screens.
    window.setTimeout(
      () => {
        findVisibleElement(`[data-nda-signer="${signerId}"]`)?.scrollIntoView({
          block: "nearest",
          behavior: "smooth",
        })
        if (
          editableSigners &&
          (issue.kind === "name" || issue.kind === "email")
        ) {
          findVisibleElement(
            `[data-nda-signer-${issue.kind}="${signerId}"]`
          )?.focus({ preventScroll: true })
        }
      },
      wide ? 0 : 250
    )
  }

  function handleIssueClick(issue: SendIssue) {
    if (issue.kind === "signature" && issue.signerId) {
      setActiveSignerId(issue.signerId)
      armPlacing("signature")
      return
    }
    revealIssue(issue)
  }

  function handleSendClick() {
    setPlacingType(null)
    if (issues.length > 0) {
      setShowIssues(true)
      toast.error(
        issues.length === 1
          ? "One thing needs fixing before you can send"
          : `${issues.length} things need fixing before you can send`,
        { description: issues[0].message }
      )
      revealIssue(issues[0])
      return
    }
    setSendOpen(true)
  }

  async function handleSend(settings: NdaDeliverySettings) {
    try {
      await queue.flush()
    } catch (error) {
      throw new Error(
        `Your latest changes couldn't be saved, so nothing was sent. ${errorMessage(error, "")}`.trim()
      )
    }

    // Saves the delivery settings at the revision the editor's copy is based on.
    await queue.write(settings)

    let result: Awaited<ReturnType<typeof sendNda>>
    try {
      result = await sendNda(nda._id, queue.revision)
    } catch (error) {
      // 409/404: the queue stops and the editor reloads (or leaves) on its own.
      if (queue.stopOn(error)) throw error
      // If the request died after the server sent it, this moves the page to tracking.
      void reload()
      throw error
    }

    const names = new Map(
      signers.map((signer, index) => [signer.id, signerLabel(signer, index)])
    )
    const emailed = result.delivery.sent.map(
      (id) => names.get(id) ?? "a signer"
    )
    const ordered = settings.signingOrderEnabled && signers.length > 1
    toast.success("NDA sent for signature", {
      description: emailed.length
        ? `Emailed ${listFormat.format(emailed)}.${ordered ? " The others get it in order as each one signs." : ""}`
        : undefined,
    })

    const failed = result.delivery.failed
    if (failed.length > 0) {
      toast.warning(
        `The email to ${listFormat.format(failed.map((entry) => entry.name))} failed`,
        {
          description: `Copy their signing link from the next screen and share it directly. ${failed
            .map((entry) => `${entry.name}: ${entry.error}`)
            .join(" ")}`,
          duration: 20_000,
        }
      )
    }

    setSendOpen(false)
    onNdaChange(result.nda)
  }

  async function handleEditDetails() {
    setLeaving(true)
    try {
      await queue.flush()
    } catch (error) {
      setLeaving(false)
      toast.error("Your changes couldn't be saved", {
        description: errorMessage(error, "Try again in a moment."),
      })
      return
    }
    void navigate({ to: "/ndas/new", search: { edit: nda._id } })
  }

  async function handleDelete() {
    setDeleting(true)
    queue.pause()
    try {
      await queue.settle()
      await deleteNda(nda._id)
      queue.discard()
      toast.success("Draft deleted")
      void navigate({ to: "/ndas" })
    } catch (error) {
      queue.resume()
      setDeleting(false)
      toast.error(errorMessage(error, "Failed to delete the draft"))
    }
  }

  /* -------------------------------- render ------------------------------- */

  function renderPanel(variant: "aside" | "sheet") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto">
          {showIssues && issues.length > 0 ? (
            <div
              role="alert"
              className="mx-4 mt-4 rounded-lg border border-destructive/30 bg-destructive/5 p-3"
            >
              <p className="flex items-center gap-1.5 text-sm font-semibold text-destructive">
                <CircleAlertIcon className="size-4 shrink-0" />
                Fix These Before Sending
              </p>
              <ul className="mt-2 flex flex-col gap-1.5">
                {issues.map((issue) => (
                  <li key={`${issue.signerId}-${issue.kind}`}>
                    <button
                      type="button"
                      className="rounded-sm text-left text-xs text-destructive underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => handleIssueClick(issue)}
                    >
                      {issue.message}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <NdaPrepareSigners
            source={nda.source}
            signers={signers}
            fieldCounts={fieldCounts}
            activeSignerId={activeSigner?.id ?? null}
            issues={showIssues ? issues : []}
            canAddMyself={canAddMyself}
            onActivate={setActiveSignerId}
            onChange={updateSigner}
            onAdd={() => addSigner()}
            onAddMyself={addMyself}
            onMove={moveSigner}
            onRemove={removeSigner}
            onShowFields={showSignerFields}
          />

          <Separator />

          <NdaFieldPalette
            signers={signers}
            activeSignerId={activeSigner?.id ?? null}
            placingType={effectivePlacing}
            allowDrag={variant === "aside"}
            onActivateSigner={setActiveSignerId}
            onArm={armPlacing}
            onPlaceAt={placeField}
            onQuickPlace={quickPlaceField}
          />
        </div>

        {selectedField ? (
          <div className="max-h-[55%] shrink-0 overflow-y-auto border-t bg-muted/30">
            <NdaFieldInspector
              field={selectedField}
              signers={signers}
              onChange={(patch) => updateField(selectedField.id, patch)}
              onDuplicate={() => duplicateById(selectedField.id)}
              onRemove={() => removeField(selectedField.id)}
              onClose={() => setSelectedFieldId(null)}
            />
          </div>
        ) : null}
      </div>
    )
  }

  const selectedSignerIndex = selectedField
    ? signers.findIndex((signer) => signer.id === selectedField.signerId)
    : -1

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b bg-background px-4 py-2.5">
        <div className="flex min-w-48 flex-1 flex-col gap-1">
          <NdaTitleEditor value={title} onCommit={commitTitle} />
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
            <span className="font-mono">{nda.reference}</span>
            <NdaStatusBadge status="draft" />
            <SaveIndicator
              state={saveState}
              onRetry={retrySave}
              onReload={reloadDraft}
            />
          </div>
        </div>

        <div className="flex max-w-full flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="lg:hidden"
            onClick={() => setPanelOpen(true)}
          >
            <PanelLeftIcon />
            Signers and Fields
          </Button>
          {nda.source === "template" ? (
            <Button
              variant="outline"
              size="sm"
              disabled={leaving}
              onClick={() => void handleEditDetails()}
            >
              {leaving ? <Spinner className="size-3.5" /> : <PencilIcon />}
              Edit Details
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            aria-label="Delete draft"
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2Icon />
            <span className="hidden sm:inline">Delete Draft</span>
          </Button>
          <Button size="sm" onClick={handleSendClick}>
            <SendIcon />
            Send for Signature
          </Button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <aside
          aria-label="Signers and fields"
          className="hidden w-80 shrink-0 flex-col border-r bg-background lg:flex"
        >
          {renderPanel("aside")}
        </aside>

        <div className="relative flex min-w-0 flex-1 flex-col">
          <NdaPrepareCanvas
            ndaId={nda._id}
            fieldPageLimit={fieldPageLimit}
            fields={fields}
            signerColors={signerColors}
            signerNames={signerNames}
            selectedFieldId={selectedFieldId}
            placingType={effectivePlacing}
            placingColor={activeColor}
            placingSignerName={
              activeSigner
                ? signerLabel(activeSigner, Math.max(activeIndex, 0))
                : ""
            }
            onSelectField={setSelectedFieldId}
            onMoveField={commitFieldGeometry}
            onPlaceField={placeField}
            onDuplicateField={duplicateById}
            onRemoveField={removeField}
            onPagesReady={setPageSizes}
          />

          {effectivePlacing && activeSigner ? (
            <div className="pointer-events-none absolute inset-x-0 top-14 z-30 flex justify-center px-3">
              <div
                role="status"
                className="pointer-events-auto flex max-w-full items-center gap-2 rounded-full border bg-popover py-1 pr-1 pl-3 text-xs text-popover-foreground shadow-md"
              >
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: activeColor }}
                />
                <span className="min-w-0 truncate">
                  Click on a page to place the{" "}
                  {NDA_FIELD_META[effectivePlacing].label.toLowerCase()} field
                  for{" "}
                  <span className="font-medium">
                    {signerLabel(activeSigner, Math.max(activeIndex, 0))}
                  </span>
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  className="rounded-full"
                  onClick={() => setPlacingType(null)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : null}

          {selectedField ? (
            <div className="absolute inset-x-3 bottom-3 z-30 flex items-center gap-2 rounded-lg border bg-popover p-2 pl-3 text-popover-foreground shadow-lg lg:hidden">
              <span
                aria-hidden
                className="size-2.5 shrink-0 rounded-full"
                style={{
                  backgroundColor: ndaSignerColor(
                    Math.max(selectedSignerIndex, 0)
                  ),
                }}
              />
              <span className="min-w-0 flex-1 truncate text-sm">
                <span className="font-medium">{fieldLabel(selectedField)}</span>
                <span className="text-muted-foreground">
                  {" "}
                  &middot;{" "}
                  {signerNames.get(selectedField.signerId) ?? "Unassigned"}
                </span>
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPanelOpen(true)}
              >
                <SlidersHorizontalIcon />
                Edit
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Duplicate field"
                onClick={() => duplicateById(selectedField.id)}
              >
                <CopyIcon />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                className="hover:bg-destructive/10 hover:text-destructive"
                aria-label="Delete field"
                onClick={() => removeField(selectedField.id)}
              >
                <Trash2Icon />
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      <Sheet open={panelOpen} onOpenChange={setPanelOpen}>
        <SheetContent
          side="left"
          className="w-[min(22rem,92vw)] gap-0 p-0 sm:max-w-none"
        >
          <SheetHeader className="border-b">
            <SheetTitle>Signers and Fields</SheetTitle>
            <SheetDescription className="sr-only">
              Manage who signs and place their fields.
            </SheetDescription>
          </SheetHeader>
          {renderPanel("sheet")}
        </SheetContent>
      </Sheet>

      <NdaPrepareSendDialog
        open={sendOpen}
        onOpenChange={setSendOpen}
        nda={nda}
        title={title}
        signers={signers}
        fieldCounts={fieldCounts}
        onSend={handleSend}
      />

      <NdaUnsavedChangesDialog
        open={leaveBlocker.status === "blocked"}
        description={`Your latest edits to “${title}” couldn't be saved. If you leave now, they'll be lost.`}
        onStay={() => leaveBlocker.reset?.()}
        onLeave={() => {
          queue.discard()
          leaveBlocker.proceed?.()
        }}
      />

      <Dialog
        open={deleteOpen}
        onOpenChange={(open) => !deleting && setDeleteOpen(open)}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Delete This Draft?</DialogTitle>
            <DialogDescription>
              &ldquo;{title}&rdquo;, its document and every field you placed
              will be permanently deleted. Nobody has been emailed yet.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={deleting}
              onClick={() => setDeleteOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deleting}
              onClick={() => void handleDelete()}
            >
              {deleting ? <Spinner className="size-3.5" /> : <Trash2Icon />}
              Delete Draft
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function SaveIndicator({
  state,
  onRetry,
  onReload,
}: {
  state: NdaSaveState
  onRetry: () => void
  onReload: () => void
}) {
  return (
    <span aria-live="polite" className="flex min-w-0 items-center gap-1.5">
      {state.status === "error" || state.status === "rejected" ? (
        <>
          <CloudAlertIcon className="size-3.5 shrink-0 text-destructive" />
          <span
            className="max-w-72 truncate text-destructive"
            title={state.error ?? undefined}
          >
            Not saved{state.error ? `: ${state.error}` : ""}
          </span>
          {/* Content the server refused can't be retried as is; start over from its copy. */}
          <button
            type="button"
            className="shrink-0 rounded-sm font-medium text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            onClick={state.status === "rejected" ? onReload : onRetry}
          >
            {state.status === "rejected" ? "Reload Draft" : "Retry"}
          </button>
        </>
      ) : state.status === "conflict" || state.status === "gone" ? (
        <>
          <Spinner className="size-3 shrink-0" />
          Reloading...
        </>
      ) : state.status === "saved" ? (
        <>
          <CloudCheckIcon className="size-3.5 shrink-0" />
          All changes saved
        </>
      ) : (
        <>
          <Spinner className="size-3 shrink-0" />
          Saving...
        </>
      )}
    </span>
  )
}

function NdaTitleEditor({
  value,
  onCommit,
}: {
  value: string
  onCommit: (next: string) => void
}) {
  // null while not editing.
  const [draft, setDraft] = useState<string | null>(null)

  if (draft === null) {
    return (
      <h1 className="min-w-0">
        <button
          type="button"
          className="group flex max-w-full items-center gap-1.5 rounded-sm text-left text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring"
          title="Rename"
          onClick={() => setDraft(value)}
        >
          <span className="truncate">{value}</span>
          <PencilIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
          />
          <span className="sr-only">(rename)</span>
        </button>
      </h1>
    )
  }

  function finish(input: HTMLInputElement, commit: boolean) {
    // Unmounting the input can fire a late blur; only the first finish counts.
    if (input.dataset.settled) return
    input.dataset.settled = "true"
    const next = (draft ?? "").trim()
    setDraft(null)
    if (commit && next && next !== value) onCommit(next)
  }

  return (
    <Input
      autoFocus
      value={draft}
      maxLength={200}
      aria-label="NDA title"
      className="h-8 max-w-xl text-base font-semibold md:text-base"
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={(event) => finish(event.currentTarget, true)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault()
          finish(event.currentTarget, true)
        } else if (event.key === "Escape") {
          event.preventDefault()
          finish(event.currentTarget, false)
        }
      }}
    />
  )
}
