import { useEffect, useState, type ComponentType, type ReactNode } from "react"
import { useNavigate } from "@tanstack/react-router"
import {
  AlertTriangleIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  BanIcon,
  BellIcon,
  CircleCheckIcon,
  CircleXIcon,
  ClockIcon,
  CopyPlusIcon,
  DownloadIcon,
  FileDownIcon,
  HourglassIcon,
  MoreHorizontalIcon,
  SignatureIcon,
} from "lucide-react"
import { toast } from "sonner"

import { NdaStatusBadge } from "@/components/ndas/nda-badges"
import { StatusBadge, type StatusTone } from "@/components/status-badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useSession } from "@/lib/auth-client"
import { formatDate } from "@/lib/format"
import {
  NDA_KIND_LABELS,
  downloadNdaDocument,
  duplicateNda,
  getNdaSignerLink,
  remindNda,
  restoreNda,
  type NdaSigner,
} from "@/lib/ndas"
import { cn } from "@/lib/utils"
import type { NdaViewProps } from "@/pages/nda-detail-page"

import { NdaTrackingActivity } from "./nda-tracking-activity"
import { NdaTrackingDetails } from "./nda-tracking-details"
import {
  NdaTrackingArchiveDialog,
  NdaTrackingEditRecipientDialog,
  NdaTrackingVoidDialog,
} from "./nda-tracking-dialogs"
import { NdaTrackingDocument } from "./nda-tracking-document"
import { NdaTrackingSigners, type NdaSignerActions } from "./nda-tracking-signers"
import {
  LIVE_REFRESH_MS,
  copyFetchedText,
  describeNdaStatus,
  errorMessage,
  formatNames,
  isSignersTurn,
  plural,
  remindableSigners,
  reminderOutcome,
  sameEmail,
  useNow,
} from "./nda-tracking-utils"

const CALLOUT_TONES: Record<StatusTone, { box: string; icon: string }> = {
  info: { box: "border-info/20 bg-info/5", icon: "text-info" },
  success: { box: "border-success/20 bg-success/5", icon: "text-success" },
  warning: { box: "border-warning/30 bg-warning/10", icon: "text-warning" },
  destructive: { box: "border-destructive/20 bg-destructive/5", icon: "text-destructive" },
  neutral: { box: "border-border bg-muted/50", icon: "text-muted-foreground" },
}

const STATUS_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  sent: ClockIcon,
  completed: CircleCheckIcon,
  declined: CircleXIcon,
  voided: BanIcon,
  expired: HourglassIcon,
}

/** What a sender sees once an NDA has left draft: document, signers, audit trail and actions. */
export function NdaTrackingView({ nda, onNdaChange, reload }: NdaViewProps) {
  const navigate = useNavigate()
  const { data: session } = useSession()
  const viewerEmail = session?.user.email ?? null
  const now = useNow()

  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [voidOpen, setVoidOpen] = useState(false)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [editSigner, setEditSigner] = useState<NdaSigner | null>(null)

  // Paused while a dialog is open so the page behind it doesn't shift mid-edit.
  const live = nda.status === "sent" && !voidOpen && !archiveOpen && !editOpen

  useEffect(() => {
    if (!live) return
    let inFlight = false
    let lastStarted = 0
    const refresh = () => {
      if (inFlight || document.visibilityState !== "visible") return
      // Focus and visibilitychange fire together when switching back to the tab.
      if (Date.now() - lastStarted < 2_000) return
      inFlight = true
      lastStarted = Date.now()
      void reload().finally(() => {
        inFlight = false
      })
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refresh()
    }
    const timer = window.setInterval(refresh, LIVE_REFRESH_MS)
    document.addEventListener("visibilitychange", onVisibilityChange)
    window.addEventListener("focus", refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", onVisibilityChange)
      window.removeEventListener("focus", refresh)
    }
  }, [live, reload])

  const isPending = (key: string) => pendingKeys.has(key)

  async function track(key: string, fallback: string, task: () => Promise<void>) {
    setPendingKeys((current) => new Set(current).add(key))
    try {
      await task()
    } catch (error) {
      toast.error(errorMessage(error, fallback))
    } finally {
      setPendingKeys((current) => {
        const next = new Set(current)
        next.delete(key)
        return next
      })
    }
  }

  const summary = describeNdaStatus(nda, { now, viewerEmail })
  const isSent = nda.status === "sent"
  const isTerminal = nda.status !== "sent" && nda.status !== "draft"
  const waitingNow = nda.signers.filter((signer) => isSignersTurn(nda, signer))
  const remindable = remindableSigners(nda, now)
  const mySigner = waitingNow.find((signer) => sameEmail(signer.email, viewerEmail)) ?? null

  function remind(signer?: NdaSigner) {
    const before = nda
    void track(signer ? `remind:${signer.id}` : "remind-all", "Failed to send the reminder", async () => {
      const { reminded, nda: updated } = await remindNda(nda._id, signer?.id)
      onNdaChange(updated)
      // Who was reminded or skipped comes from the server's answer, not the local clock.
      const outcome = reminderOutcome(before, updated, signer?.id)
      const who =
        outcome.reminded.length === reminded
          ? formatNames(outcome.reminded.map((target) => target.name))
          : plural(reminded, "signer")
      const skipped = outcome.skipped
      toast.success(
        skipped.length > 0
          ? `Reminder sent to ${who}. Skipped ${formatNames(skipped.map((other) => other.name))}, who ${
              skipped.length === 1 ? "was" : "were"
            } reminded in the last 5 minutes.`
          : `Reminder sent to ${who}`
      )
      if (outcome.failed.length > 0) {
        toast.error(
          `The reminder email to ${formatNames(outcome.failed.map((target) => target.name))} could not be delivered.`
        )
      }
    })
  }

  function copyLink(signer: NdaSigner) {
    void track(`link:${signer.id}`, "Failed to copy the signing link", async () => {
      const { value, copied } = await copyFetchedText(
        async () => (await getNdaSignerLink(nda._id, signer.id)).url
      )
      if (copied) {
        toast.success(`Signing link for ${signer.name} copied`, {
          description: "It's personal to them: anyone with this link can sign as them, so share it only with them.",
        })
      } else {
        toast.error("Your browser blocked clipboard access", {
          description: value,
          action: {
            label: "Copy",
            onClick: () =>
              void navigator.clipboard.writeText(value).then(
                () => toast.success(`Signing link for ${signer.name} copied`),
                () => toast.error("Failed to copy")
              ),
          },
        })
      }
      // Fetching a link is recorded in the audit trail.
      void reload()
    })
  }

  function signNow(signer: NdaSigner) {
    // Opened inside the click so popup blockers allow it; pointed at the link once it arrives.
    const tab = window.open("", "_blank")
    void track(`sign:${signer.id}`, "Failed to open the signing page", async () => {
      let url: string
      try {
        url = (await getNdaSignerLink(nda._id, signer.id)).url
      } catch (error) {
        tab?.close()
        throw error
      }
      if (tab && !tab.closed) {
        tab.opener = null
        tab.location.href = url
      } else {
        toast("Your browser blocked the signing tab", {
          action: {
            label: "Open Signing Page",
            onClick: () => window.open(url, "_blank", "noopener,noreferrer"),
          },
        })
      }
      void reload()
    })
  }

  function download(variant: "signed" | "original") {
    const fileName =
      variant === "signed"
        ? `${nda.reference} - signed.pdf`
        : nda.document.originalName || `${nda.reference}.pdf`
    void track(
      `download:${variant}`,
      variant === "signed" ? "Failed to download the signed PDF" : "Failed to download the original PDF",
      async () => {
        await downloadNdaDocument(nda._id, variant, fileName)
        // Downloads are recorded in the audit trail.
        void reload()
      }
    )
  }

  function duplicate() {
    void track("duplicate", "Failed to duplicate the NDA", async () => {
      const copy = await duplicateNda(nda._id)
      toast.success(`Duplicated as a new draft, ${copy.reference}`)
      await navigate({ to: "/ndas/$id", params: { id: copy._id } })
    })
  }

  function restore() {
    void track("restore", "Failed to restore the NDA", async () => {
      await restoreNda(nda._id)
      await reload()
      toast.success(`${nda.reference} is back in your NDA list`)
    })
  }

  function openEdit(signer: NdaSigner) {
    setEditSigner(signer)
    setEditOpen(true)
  }

  const signerActions: NdaSignerActions = {
    isPending,
    onCopyLink: copyLink,
    onRemind: remind,
    onEdit: openEdit,
    onSignNow: signNow,
  }

  const tone = CALLOUT_TONES[summary.tone]
  const StatusIcon = summary.tone === "warning" && isSent ? AlertTriangleIcon : (STATUS_ICONS[nda.status] ?? ClockIcon)

  const remindHint =
    remindable.length > 0
      ? `Emails ${formatNames(remindable.map((signer) => signer.name))} a reminder to sign`
      : waitingNow.length > 0
        ? "Everyone waiting was reminded in the last 5 minutes. Try again in a few minutes."
        : "No one is waiting to sign right now."

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:overflow-hidden">
      <header className="shrink-0 border-b px-4 py-4 md:px-6">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <h1 className="min-w-0 text-xl font-semibold tracking-tight break-words">{nda.title}</h1>
              <NdaStatusBadge status={nda.status} />
              {nda.archivedAt ? (
                <StatusBadge tone="neutral" icon={ArchiveIcon}>
                  Archived
                </StatusBadge>
              ) : null}
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
              <span className="font-mono text-xs">{nda.reference}</span>
              <span aria-hidden>·</span>
              <span>{NDA_KIND_LABELS[nda.kind]}</span>
              {nda.counterpartyName ? (
                <>
                  <span aria-hidden>·</span>
                  <span>
                    with <span className="font-medium text-foreground">{nda.counterpartyName}</span>
                  </span>
                </>
              ) : null}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isSent && mySigner ? (
              <Button size="sm" disabled={isPending(`sign:${mySigner.id}`)} onClick={() => signNow(mySigner)}>
                {isPending(`sign:${mySigner.id}`) ? <Spinner aria-hidden /> : <SignatureIcon />}
                Sign Now
              </Button>
            ) : null}
            {isSent ? (
              <WithTooltip hint={remindHint} disabled={remindable.length === 0}>
                <Button
                  size="sm"
                  variant={mySigner ? "outline" : "default"}
                  disabled={remindable.length === 0 || isPending("remind-all")}
                  onClick={() => remind()}
                >
                  {isPending("remind-all") ? <Spinner aria-hidden /> : <BellIcon />}
                  Send Reminder
                </Button>
              </WithTooltip>
            ) : null}
            {isSent ? (
              <Button size="sm" variant="destructive" onClick={() => setVoidOpen(true)}>
                <BanIcon />
                Void
              </Button>
            ) : null}
            {nda.status === "completed" ? (
              <Button size="sm" disabled={isPending("download:signed")} onClick={() => download("signed")}>
                {isPending("download:signed") ? <Spinner aria-hidden /> : <DownloadIcon />}
                Download Signed PDF
              </Button>
            ) : null}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="outline" aria-label="More actions">
                  <MoreHorizontalIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem disabled={isPending("download:original")} onSelect={() => download("original")}>
                  <FileDownIcon />
                  Download Original
                </DropdownMenuItem>
                <DropdownMenuItem disabled={isPending("duplicate")} onSelect={duplicate}>
                  <CopyPlusIcon />
                  Duplicate
                </DropdownMenuItem>
                {nda.archivedAt || isTerminal ? <DropdownMenuSeparator /> : null}
                {nda.archivedAt ? (
                  <DropdownMenuItem disabled={isPending("restore")} onSelect={restore}>
                    <ArchiveRestoreIcon />
                    Restore
                  </DropdownMenuItem>
                ) : isTerminal ? (
                  <DropdownMenuItem onSelect={() => setArchiveOpen(true)}>
                    <ArchiveIcon />
                    Archive
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <div className={cn("mt-3 flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm", tone.box)}>
          <StatusIcon className={cn("mt-0.5 size-4 shrink-0", tone.icon)} />
          <p className="min-w-0 break-words">
            <span className="font-medium">{summary.headline}.</span>
            {summary.detail ? <span className="text-muted-foreground"> {summary.detail}</span> : null}
          </p>
        </div>

        {nda.archivedAt ? (
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <ArchiveIcon className="size-3.5" />
            <span>Archived on {formatDate(nda.archivedAt)}, so it&apos;s hidden from your NDA list.</span>
            <Button variant="outline" size="xs" disabled={isPending("restore")} onClick={restore}>
              {isPending("restore") ? <Spinner aria-hidden className="size-3" /> : <ArchiveRestoreIcon />}
              Restore
            </Button>
          </div>
        ) : null}
      </header>

      <div className="flex flex-col lg:min-h-0 lg:flex-1 lg:flex-row">
        <div className="flex h-[75svh] shrink-0 flex-col border-b lg:h-auto lg:min-h-0 lg:flex-1 lg:shrink lg:border-b-0">
          <NdaTrackingDocument nda={nda} />
        </div>
        <aside
          aria-label="Signers, activity and details"
          className="divide-y lg:min-h-0 lg:w-[400px] lg:shrink-0 lg:overflow-y-auto lg:border-l xl:w-[440px]"
        >
          <NdaTrackingSigners nda={nda} now={now} viewerEmail={viewerEmail} actions={signerActions} />
          <NdaTrackingActivity events={nda.events} now={now} />
          <NdaTrackingDetails nda={nda} now={now} />
        </aside>
      </div>

      <NdaTrackingVoidDialog nda={nda} open={voidOpen} onOpenChange={setVoidOpen} onVoided={onNdaChange} />
      <NdaTrackingArchiveDialog nda={nda} open={archiveOpen} onOpenChange={setArchiveOpen} />
      <NdaTrackingEditRecipientDialog
        nda={nda}
        signer={editSigner}
        open={editOpen}
        onOpenChange={setEditOpen}
        onUpdated={onNdaChange}
      />
    </div>
  )
}

/** Tooltip that still works when the wrapped button is disabled (disabled buttons get no pointer events). */
function WithTooltip({ hint, disabled, children }: { hint: string; disabled: boolean; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {disabled ? (
          <span tabIndex={0} className="inline-flex rounded-md focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
            {children}
          </span>
        ) : (
          children
        )}
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  )
}
