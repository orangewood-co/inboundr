import { useId } from "react"
import {
  AlertTriangleIcon,
  BellIcon,
  CheckIcon,
  LinkIcon,
  MessageSquareXIcon,
  PencilIcon,
  SignatureIcon,
} from "lucide-react"

import { NdaSignerDot, NdaSignerProgress, NdaSignerStatusBadge } from "@/components/ndas/nda-badges"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { formatDateTime, formatFullDateTime } from "@/lib/format"
import type { NdaDetail, NdaSigner } from "@/lib/ndas"
import { cn } from "@/lib/utils"

import {
  formatNames,
  isOpenSigner,
  isSignersTurn,
  minutesLabel,
  plural,
  relativeTime,
  reminderCooldownLeft,
  routedSigners,
  sameEmail,
} from "./nda-tracking-utils"

export interface NdaSignerActions {
  isPending: (key: string) => boolean
  onCopyLink: (signer: NdaSigner) => void
  onRemind: (signer: NdaSigner) => void
  onEdit: (signer: NdaSigner) => void
  onSignNow: (signer: NdaSigner) => void
}

const SIGNATURE_KIND_LABELS: Record<NonNullable<NdaSigner["signatureKind"]>, string> = {
  drawn: "drawn signature",
  typed: "typed signature",
  uploaded: "uploaded signature",
}

export function NdaTrackingSigners({
  nda,
  now,
  viewerEmail,
  actions,
}: {
  nda: NdaDetail
  now: number
  viewerEmail: string | null
  actions: NdaSignerActions
}) {
  const headingId = useId()
  const routed = routedSigners(nda)
  const ordered = nda.signingOrderEnabled

  return (
    <section aria-labelledby={headingId} className="px-4 py-5 md:px-5">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id={headingId} className="text-sm font-semibold">
            Signers
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {ordered
              ? "Signing in order: each signer gets the request after the one before them signs."
              : "Everyone received the request at the same time and can sign in any order."}
          </p>
        </div>
        <NdaSignerProgress signedCount={nda.signedCount} signerCount={nda.signerCount} className="w-28 shrink-0" />
      </div>

      <ol className="mt-4 flex flex-col">
        {routed.map(({ signer, colorIndex }, position) => (
          <SignerRow
            key={signer.id}
            nda={nda}
            signer={signer}
            colorIndex={colorIndex}
            isLast={position === routed.length - 1}
            now={now}
            viewerEmail={viewerEmail}
            actions={actions}
          />
        ))}
      </ol>
    </section>
  )
}

function SignerRow({
  nda,
  signer,
  colorIndex,
  isLast,
  now,
  viewerEmail,
  actions,
}: {
  nda: NdaDetail
  signer: NdaSigner
  colorIndex: number
  isLast: boolean
  now: number
  viewerEmail: string | null
  actions: NdaSignerActions
}) {
  const ordered = nda.signingOrderEnabled
  const isYou = sameEmail(signer.email, viewerEmail)
  const open = nda.status === "sent" && isOpenSigner(signer)
  const turn = isSignersTurn(nda, signer)
  const waitingTurn = open && !turn
  const cooldown = reminderCooldownLeft(signer, now)

  const predecessors = waitingTurn
    ? nda.signers.filter((other) => other.order < signer.order && other.status !== "signed")
    : []

  const affiliation = [signer.title, signer.company].filter(Boolean).join(", ")
  const meta = [signer.role, affiliation].filter(Boolean).join(" · ")

  return (
    <li className={cn("flex gap-3", !isLast && "pb-3")}>
      {ordered ? (
        <div className="flex flex-col items-center">
          <OrderMarker signer={signer} turn={turn} />
          {!isLast ? <span aria-hidden className="mt-1 w-px flex-1 bg-border" /> : null}
        </div>
      ) : null}

      <div
        className={cn(
          "min-w-0 flex-1 rounded-lg border bg-card p-3",
          turn && ordered && "border-info/40",
          open && signer.emailError && "border-warning/50"
        )}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <NdaSignerDot index={colorIndex} />
              <p className="truncate text-sm font-medium">{signer.name}</p>
              {isYou ? <span className="shrink-0 text-xs text-muted-foreground">(you)</span> : null}
            </div>
            <p className="mt-0.5 truncate text-xs text-muted-foreground" title={signer.email}>
              {signer.email}
            </p>
            {meta ? (
              <p className="mt-0.5 truncate text-xs text-muted-foreground" title={meta}>
                {meta}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <NdaSignerStatusBadge status={signer.status} />
            {ordered && open ? (
              <span className={cn("text-[11px] font-medium", turn ? "text-info" : "text-muted-foreground")}>
                {turn ? (isYou ? "Your turn" : "Their turn") : "Waiting for turn"}
              </span>
            ) : null}
          </div>
        </div>

        <SignerTimeline signer={signer} now={now} />

        {waitingTurn && predecessors.length > 0 ? (
          <p className="mt-2.5 text-xs text-muted-foreground">
            Gets the signing request after {formatNames(predecessors.map((other) => other.name))}{" "}
            {predecessors.length === 1 ? "signs" : "sign"}.
          </p>
        ) : null}

        {open && turn && signer.status === "pending" && !signer.emailError ? (
          <p className="mt-2.5 text-xs text-muted-foreground">
            The signing request hasn&apos;t been emailed yet. Send a reminder to email it now.
          </p>
        ) : null}

        {open && signer.emailError ? (
          <div className="mt-2.5 flex gap-2 rounded-md border border-warning/30 bg-warning/10 p-2.5 text-xs">
            <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-warning" />
            <div className="min-w-0 space-y-1">
              <p className="font-medium text-foreground">The signing email could not be delivered</p>
              <p className="break-words text-muted-foreground">{signer.emailError}</p>
              <p className="text-muted-foreground">
                Copy the signing link and share it another way, or use Edit Recipient to fix the address and
                send a new email.
              </p>
            </div>
          </div>
        ) : null}

        {signer.status === "declined" ? (
          <div className="mt-2.5 flex gap-2 rounded-md border border-destructive/20 bg-destructive/5 p-2.5 text-xs">
            <MessageSquareXIcon className="mt-0.5 size-3.5 shrink-0 text-destructive" />
            <p className="min-w-0 break-words text-muted-foreground">
              {signer.declineReason ? (
                <>
                  <span className="font-medium text-foreground">Reason: </span>“{signer.declineReason}”
                </>
              ) : (
                "No reason was given."
              )}
            </p>
          </div>
        ) : null}

        {open ? (
          <SignerActions
            signer={signer}
            canSignNow={isYou && turn}
            canRemind={turn}
            cooldown={cooldown}
            actions={actions}
          />
        ) : null}

        {signer.reminderCount > 0 || (open && turn && cooldown > 0) ? (
          <p className="mt-2 text-[11px] text-muted-foreground">
            {signer.reminderCount > 0 ? (
              <>
                Reminded {plural(signer.reminderCount, "time")}
                {signer.lastReminderAt ? (
                  <>
                    , most recently{" "}
                    <time dateTime={signer.lastReminderAt} title={formatFullDateTime(signer.lastReminderAt)}>
                      {relativeTime(signer.lastReminderAt, now)}
                    </time>
                  </>
                ) : null}
                .
              </>
            ) : null}
            {open && turn && cooldown > 0 ? ` You can send another reminder in ${minutesLabel(cooldown)}.` : null}
          </p>
        ) : null}
      </div>
    </li>
  )
}

function OrderMarker({ signer, turn }: { signer: NdaSigner; turn: boolean }) {
  const label =
    signer.status === "signed"
      ? `Signer ${signer.order}, signed`
      : turn
        ? `Signer ${signer.order}, their turn`
        : `Signer ${signer.order}`
  return (
    <span
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold tabular-nums",
        signer.status === "signed" && "border-success/30 bg-success/15 text-success",
        signer.status === "declined" && "border-destructive/30 bg-destructive/10 text-destructive",
        turn && "border-info bg-info/10 text-info ring-3 ring-info/15",
        signer.status !== "signed" && signer.status !== "declined" && !turn && "bg-muted text-muted-foreground"
      )}
    >
      <span aria-hidden className="flex items-center">{signer.status === "signed" ? <CheckIcon className="size-3.5" /> : signer.order}</span>
      <span className="sr-only">{label}</span>
    </span>
  )
}

function SignerTimeline({ signer, now }: { signer: NdaSigner; now: number }) {
  const rows: Array<{ label: string; at: string; extra?: string | null }> = []
  if (signer.sentAt) rows.push({ label: "Sent", at: signer.sentAt })
  if (signer.viewedAt) rows.push({ label: "Viewed", at: signer.viewedAt })
  if (signer.signedAt) {
    rows.push({
      label: "Signed",
      at: signer.signedAt,
      extra: [
        signer.signatureKind ? SIGNATURE_KIND_LABELS[signer.signatureKind] : null,
        signer.signedIp ? `IP ${signer.signedIp}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
    })
  }
  if (signer.declinedAt) rows.push({ label: "Declined", at: signer.declinedAt })
  if (rows.length === 0) return null

  return (
    <dl className="mt-2.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="text-muted-foreground">{row.label}</dt>
          <dd className="min-w-0">
            <time dateTime={row.at} title={formatFullDateTime(row.at)}>
              {formatDateTime(row.at)}
            </time>
            <span className="text-muted-foreground"> · {relativeTime(row.at, now)}</span>
            {row.extra ? <span className="block truncate text-muted-foreground">{row.extra}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function SignerActions({
  signer,
  canSignNow,
  canRemind,
  cooldown,
  actions,
}: {
  signer: NdaSigner
  canSignNow: boolean
  canRemind: boolean
  cooldown: number
  actions: NdaSignerActions
}) {
  const linkPending = actions.isPending(`link:${signer.id}`)
  const remindPending = actions.isPending(`remind:${signer.id}`)
  const signPending = actions.isPending(`sign:${signer.id}`)

  return (
    <div className="mt-3 flex flex-wrap gap-1.5">
      {canSignNow ? (
        <Button
          size="xs"
          disabled={signPending}
          aria-label={`Sign now as ${signer.name}`}
          onClick={() => actions.onSignNow(signer)}
        >
          {signPending ? <Spinner aria-hidden className="size-3" /> : <SignatureIcon />}
          Sign Now
        </Button>
      ) : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="outline"
            size="xs"
            disabled={linkPending}
            aria-label={`Copy signing link for ${signer.name}`}
            onClick={() => actions.onCopyLink(signer)}
          >
            {linkPending ? <Spinner aria-hidden className="size-3" /> : <LinkIcon />}
            Copy Signing Link
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          This link is personal to {signer.name}: anyone who has it can sign as them.
        </TooltipContent>
      </Tooltip>
      {canRemind ? (
        <Button
          variant="outline"
          size="xs"
          disabled={remindPending || cooldown > 0}
          aria-label={`Send reminder to ${signer.name}`}
          onClick={() => actions.onRemind(signer)}
        >
          {remindPending ? <Spinner aria-hidden className="size-3" /> : <BellIcon />}
          Send Reminder
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="xs"
        aria-label={`Edit recipient ${signer.name}`}
        onClick={() => actions.onEdit(signer)}
      >
        <PencilIcon />
        Edit Recipient
      </Button>
    </div>
  )
}
