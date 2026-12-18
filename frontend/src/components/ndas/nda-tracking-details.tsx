import { useId, useState, type ReactNode } from "react"
import { AlertTriangleIcon, CheckIcon, CopyIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { formatBytes } from "@/lib/drive"
import { formatDateTime, formatFullDateTime } from "@/lib/format"
import type { NdaDetail } from "@/lib/ndas"
import { cn, copyToClipboard } from "@/lib/utils"

import { EXPIRY_WARNING_MS, plural, relativeTime, shortHash, toTime } from "./nda-tracking-utils"

function reminderLabel(days: number | null): string {
  if (days === null) return "Off"
  if (days === 7) return "Every week"
  return `Every ${plural(days, "day")}`
}

export function NdaTrackingDetails({ nda, now }: { nda: NdaDetail; now: number }) {
  const headingId = useId()
  const expiresAt = toTime(nda.expiresAt)
  const expiryUrgent =
    nda.status === "sent" && expiresAt !== null && expiresAt - now <= EXPIRY_WARNING_MS

  return (
    <section aria-labelledby={headingId} className="px-4 py-5 md:px-5">
      <h2 id={headingId} className="text-sm font-semibold">
        Details
      </h2>

      <dl className="mt-3 grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
        <DetailRow label="Created by">
          <span className="block truncate">{nda.createdByName || "-"}</span>
          {nda.createdByEmail ? (
            <span className="block truncate text-xs text-muted-foreground" title={nda.createdByEmail}>
              {nda.createdByEmail}
            </span>
          ) : null}
        </DetailRow>
        <DetailRow label="Created">
          <Timestamp value={nda.createdAt} />
        </DetailRow>
        <DetailRow label="Sent">
          <Timestamp value={nda.sentAt} />
        </DetailRow>
        {nda.completedAt ? (
          <DetailRow label="Completed">
            <Timestamp value={nda.completedAt} />
          </DetailRow>
        ) : null}
        {nda.status === "declined" && nda.declinedAt ? (
          <DetailRow label="Declined">
            <Timestamp value={nda.declinedAt} />
          </DetailRow>
        ) : null}
        {nda.voidedAt ? (
          <DetailRow label="Voided">
            <Timestamp value={nda.voidedAt} />
          </DetailRow>
        ) : null}
        <DetailRow label={nda.status === "expired" ? "Expired" : "Expires"}>
          {nda.status === "expired" ? (
            <Timestamp value={nda.expiredAt ?? nda.expiresAt} />
          ) : nda.expiresAt ? (
            <span className={cn("inline-flex flex-wrap items-center gap-x-1.5", expiryUrgent && "font-medium text-warning")}>
              {expiryUrgent ? <AlertTriangleIcon className="size-3.5 shrink-0" /> : null}
              <Timestamp value={nda.expiresAt} />
              {nda.status === "sent" ? (
                <span className={cn("text-xs", !expiryUrgent && "text-muted-foreground")}>
                  ({expiresAt !== null && expiresAt <= now ? "deadline passed" : relativeTime(nda.expiresAt, now)})
                </span>
              ) : null}
            </span>
          ) : (
            <span className="text-muted-foreground">No expiry date</span>
          )}
        </DetailRow>
        <DetailRow label="Automatic reminders">
          {reminderLabel(nda.reminderIntervalDays)}
          {nda.reminderIntervalDays !== null && nda.status !== "sent" ? (
            <span className="block text-xs text-muted-foreground">Stopped now that signing has ended</span>
          ) : null}
        </DetailRow>
        <DetailRow label="Signing order">
          {nda.signingOrderEnabled ? "On: one signer at a time" : "Off: everyone signs at once"}
        </DetailRow>
        <DetailRow label="Document">
          <span className="block">
            {plural(nda.document.pageCount || nda.pageCount, "page")}
            {nda.document.size ? ` · ${formatBytes(nda.document.size)}` : ""}
          </span>
          {nda.document.originalName ? (
            <span className="block truncate text-xs text-muted-foreground" title={nda.document.originalName}>
              {nda.document.originalName}
            </span>
          ) : null}
        </DetailRow>
      </dl>

      {nda.message.trim() ? (
        <div className="mt-5">
          <h3 className="text-xs font-semibold">Message to Signers</h3>
          <blockquote className="mt-1.5 rounded-md border-l-2 bg-muted/50 px-3 py-2 text-sm whitespace-pre-line break-words text-muted-foreground">
            {nda.message}
          </blockquote>
        </div>
      ) : null}

      <div className="mt-5">
        <h3 className="text-xs font-semibold">Document Integrity</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          SHA-256 fingerprints. Changing even one byte of a file changes its fingerprint, so a copy that matches
          is exactly the file recorded here.
        </p>
        <div className="mt-2 flex flex-col gap-1.5">
          <HashRow label="Original document" hash={nda.document.sha256} />
          {nda.signedDocument ? (
            <HashRow
              label="Signed copy"
              hash={nda.signedDocument.sha256}
              note={nda.signedDocument.generatedAt ? `Generated ${formatDateTime(nda.signedDocument.generatedAt)}` : null}
            />
          ) : null}
        </div>
      </div>
    </section>
  )
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  )
}

function Timestamp({ value }: { value: string | null }) {
  if (!value) return <span className="text-muted-foreground">-</span>
  return (
    <time dateTime={value} title={formatFullDateTime(value)}>
      {formatDateTime(value)}
    </time>
  )
}

function HashRow({ label, hash, note }: { label: string; hash: string; note?: string | null }) {
  const [copied, setCopied] = useState(false)

  if (!hash) return null

  return (
    <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-2.5 py-1.5">
      <div className="min-w-0 flex-1">
        <p className="text-[11px] text-muted-foreground">
          {label}
          {note ? <span> · {note}</span> : null}
        </p>
        <code className="block truncate font-mono text-xs" title={hash}>
          {shortHash(hash)}
        </code>
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Copy ${label.toLowerCase()} SHA-256`}
        onClick={() => {
          copyToClipboard(hash, "Fingerprint copied")
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1500)
        }}
      >
        {copied ? <CheckIcon className="text-success" /> : <CopyIcon />}
      </Button>
    </div>
  )
}
