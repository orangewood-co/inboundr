import type { MouseEvent } from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BanIcon,
  BellRingIcon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  Trash2Icon,
} from "lucide-react"

import { NdaSignerDot, NdaSignerProgress, NdaStatusBadge } from "@/components/ndas/nda-badges"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { formatDateTime, formatRelativeTime } from "@/lib/format"
import { NDA_KIND_LABELS, NDA_SIGNER_STATUS_META, type NdaSummary } from "@/lib/ndas"
import { cn } from "@/lib/utils"

export type NdaListAction = "duplicate" | "download" | "remind" | "void" | "delete" | "archive" | "restore"

export function NdaListTable({
  ndas,
  busyIds,
  dimmed,
  onAction,
}: {
  ndas: NdaSummary[]
  /** Rows with an action still running. */
  busyIds: ReadonlySet<string>
  /** Set while a newer page of results is loading. */
  dimmed?: boolean
  onAction: (nda: NdaSummary, action: NdaListAction) => void
}) {
  const navigate = useNavigate()

  function openRow(event: MouseEvent<HTMLTableRowElement>, id: string) {
    // Let links, buttons and text selection behave normally.
    if ((event.target as HTMLElement).closest("a, button") || window.getSelection()?.toString()) return
    void navigate({ to: "/ndas/$id", params: { id } })
  }

  return (
    <Table className={cn("min-w-[760px] transition-opacity", dimmed && "opacity-60")}>
      <TableHeader>
        <TableRow className="text-xs hover:bg-transparent">
          <TableHead className="pl-4 text-muted-foreground">NDA</TableHead>
          <TableHead className="text-muted-foreground">Counterparty</TableHead>
          <TableHead className="text-muted-foreground">Status</TableHead>
          <TableHead className="text-muted-foreground">Signers</TableHead>
          <TableHead className="text-muted-foreground">Last Activity</TableHead>
          <TableHead className="hidden text-muted-foreground lg:table-cell">Created By</TableHead>
          <TableHead className="w-12 pr-4">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {ndas.map((nda) => {
          const lastActivity = nda.lastActivityAt ?? nda.updatedAt ?? nda.createdAt
          return (
            <TableRow key={nda._id} className="cursor-pointer" onClick={(event) => openRow(event, nda._id)}>
              <TableCell className="max-w-[320px] py-3 pl-4">
                <Link
                  to="/ndas/$id"
                  params={{ id: nda._id }}
                  className="block truncate font-medium outline-none hover:underline focus-visible:underline"
                >
                  {nda.title}
                </Link>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                  {nda.reference} · {NDA_KIND_LABELS[nda.kind]}
                </p>
              </TableCell>
              <TableCell className="max-w-[220px] truncate">
                {nda.counterpartyName || <span className="text-muted-foreground">-</span>}
              </TableCell>
              <TableCell>
                <div className="flex flex-col items-start gap-1">
                  <NdaStatusBadge status={nda.status} />
                  {nda.archivedAt ? (
                    <span className="text-[11px] text-muted-foreground">Archived {formatRelativeTime(nda.archivedAt)}</span>
                  ) : null}
                </div>
              </TableCell>
              <TableCell>
                {nda.signers.length > 0 ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <div
                        tabIndex={0}
                        aria-label={`Signers: ${nda.signers.map((signer) => signer.name || signer.email).join(", ")}`}
                        className="w-fit rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                      >
                        <NdaSignerProgress signedCount={nda.signedCount} signerCount={nda.signerCount} />
                      </div>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" align="start">
                      <ul className="grid gap-1">
                        {nda.signers.map((signer, index) => (
                          <li key={signer.id} className="flex items-center gap-2">
                            <NdaSignerDot index={index} className="size-2" />
                            <span className="truncate">{signer.name || signer.email}</span>
                            <span className="ml-auto pl-3 text-muted-foreground">
                              {NDA_SIGNER_STATUS_META[signer.status].label}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </TooltipContent>
                  </Tooltip>
                ) : (
                  <NdaSignerProgress signedCount={0} signerCount={0} />
                )}
              </TableCell>
              <TableCell className="text-muted-foreground">
                <span title={formatDateTime(lastActivity)}>{formatRelativeTime(lastActivity)}</span>
              </TableCell>
              <TableCell className="hidden max-w-[180px] truncate text-muted-foreground lg:table-cell">
                {nda.createdByName || "-"}
              </TableCell>
              <TableCell className="pr-4 text-right" onClick={(event) => event.stopPropagation()}>
                <NdaRowActions nda={nda} busy={busyIds.has(nda._id)} onAction={onAction} />
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

function NdaRowActions({
  nda,
  busy,
  onAction,
}: {
  nda: NdaSummary
  busy: boolean
  onAction: (nda: NdaSummary, action: NdaListAction) => void
}) {
  const isSent = nda.status === "sent"
  const archived = Boolean(nda.archivedAt)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={`Actions for ${nda.title}`}>
          {busy ? <Spinner className="size-4" /> : <EllipsisIcon />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        <DropdownMenuItem asChild>
          <Link to="/ndas/$id" params={{ id: nda._id }}>
            <ExternalLinkIcon />
            Open
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAction(nda, "duplicate")}>
          <CopyIcon />
          Duplicate
        </DropdownMenuItem>
        {nda.status === "completed" ? (
          <DropdownMenuItem onSelect={() => onAction(nda, "download")}>
            <DownloadIcon />
            Download Signed Copy
          </DropdownMenuItem>
        ) : null}
        {isSent ? (
          <DropdownMenuItem onSelect={() => onAction(nda, "remind")}>
            <BellRingIcon />
            Send Reminder
          </DropdownMenuItem>
        ) : null}

        <DropdownMenuSeparator />
        {archived ? (
          <DropdownMenuItem onSelect={() => onAction(nda, "restore")}>
            <ArchiveRestoreIcon />
            Restore
          </DropdownMenuItem>
        ) : isSent ? (
          <DropdownMenuItem variant="destructive" onSelect={() => onAction(nda, "void")}>
            <BanIcon />
            Void
          </DropdownMenuItem>
        ) : nda.status === "draft" ? (
          <DropdownMenuItem variant="destructive" onSelect={() => onAction(nda, "delete")}>
            <Trash2Icon />
            Delete
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={() => onAction(nda, "archive")}>
            <ArchiveIcon />
            Archive
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
