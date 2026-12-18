import { StatusBadge } from "@/components/status-badge"
import {
  NDA_SIGNER_STATUS_META,
  NDA_STATUS_META,
  ndaSignerColor,
  type NdaSignerStatus,
  type NdaStatus,
} from "@/lib/ndas"
import { cn } from "@/lib/utils"

export function NdaStatusBadge({ status, className }: { status: NdaStatus; className?: string }) {
  const meta = NDA_STATUS_META[status]
  return (
    <StatusBadge tone={meta.tone} className={className}>
      {meta.label}
    </StatusBadge>
  )
}

export function NdaSignerStatusBadge({
  status,
  className,
}: {
  status: NdaSignerStatus
  className?: string
}) {
  const meta = NDA_SIGNER_STATUS_META[status]
  return (
    <StatusBadge tone={meta.tone} className={className}>
      {meta.label}
    </StatusBadge>
  )
}

/** Colored dot identifying a signer by their position in the signer list. */
export function NdaSignerDot({ index, className }: { index: number; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block size-2.5 shrink-0 rounded-full", className)}
      style={{ backgroundColor: ndaSignerColor(index) }}
    />
  )
}

/** "1 of 2 signed" with a thin progress bar. */
export function NdaSignerProgress({
  signedCount,
  signerCount,
  className,
}: {
  signedCount: number
  signerCount: number
  className?: string
}) {
  if (signerCount === 0) {
    return <span className={cn("text-xs text-muted-foreground", className)}>No signers yet</span>
  }
  const percent = Math.round((signedCount / signerCount) * 100)
  return (
    <div className={cn("flex min-w-24 flex-col gap-1", className)}>
      <span className="text-xs tabular-nums text-muted-foreground">
        {signedCount} of {signerCount} signed
      </span>
      <div className="h-1 overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full", percent === 100 ? "bg-success" : "bg-info")}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  )
}
