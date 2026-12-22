import { useId, useState } from "react"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CircleCheckIcon,
  Trash2Icon,
  TriangleAlertIcon,
  UserPlusIcon,
  UserRoundIcon,
  UsersIcon,
} from "lucide-react"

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
import { NDA_MAX_SIGNERS, ndaSignerColor, type NdaSource } from "@/lib/ndas"
import { cn } from "@/lib/utils"

import {
  signerLabel,
  type DraftSigner,
  type SendIssue,
  type SignerFieldCount,
} from "./nda-prepare-utils"

const NO_FIELDS: SignerFieldCount = { total: 0, signatures: 0 }

function fieldCountLabel(count: number): string {
  return count === 1 ? "1 field" : `${count} fields`
}

export interface NdaPrepareSignersProps {
  source: NdaSource
  signers: DraftSigner[]
  fieldCounts: ReadonlyMap<string, SignerFieldCount>
  activeSignerId: string | null
  /** Only populated after a send attempt, so fresh drafts are not shouted at. */
  issues: SendIssue[]
  canAddMyself: boolean
  onActivate: (id: string) => void
  onChange: (id: string, patch: Partial<DraftSigner>) => void
  onAdd: () => void
  onAddMyself: () => void
  onMove: (id: string, direction: -1 | 1) => void
  onRemove: (id: string) => void
  onShowFields: (id: string) => void
}

export function NdaPrepareSigners({
  source,
  signers,
  fieldCounts,
  activeSignerId,
  issues,
  canAddMyself,
  onActivate,
  onChange,
  onAdd,
  onAddMyself,
  onMove,
  onRemove,
  onShowFields,
}: NdaPrepareSignersProps) {
  const headingId = useId()
  // Kept after closing so the dialog text doesn't vanish mid-animation.
  const [removal, setRemoval] = useState<{
    id: string
    label: string
    count: number
  } | null>(null)
  const [removalOpen, setRemovalOpen] = useState(false)
  const editable = source === "upload"
  const atMax = signers.length >= NDA_MAX_SIGNERS

  function requestRemove(signer: DraftSigner, index: number) {
    const count = fieldCounts.get(signer.id)?.total ?? 0
    if (count === 0) {
      onRemove(signer.id)
      return
    }
    setRemoval({ id: signer.id, label: signerLabel(signer, index), count })
    setRemovalOpen(true)
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id={headingId} className="text-sm font-semibold">
          Signers
        </h2>
        {signers.length > 0 ? (
          <span className="text-xs text-muted-foreground tabular-nums">
            {signers.length} of {NDA_MAX_SIGNERS}
          </span>
        ) : null}
      </div>

      {editable ? (
        signers.length > 1 ? (
          <p className="-mt-1 text-xs text-muted-foreground">
            If you set a signing order when sending, signers go from top to
            bottom.
          </p>
        ) : null
      ) : (
        <p className="-mt-1 text-xs text-muted-foreground">
          Signers come from the agreement details. Use Edit Details to change
          them.
        </p>
      )}

      {signers.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center">
          <div className="flex size-9 items-center justify-center rounded-full bg-muted">
            <UsersIcon className="size-4 text-muted-foreground" />
          </div>
          <p className="text-sm font-medium">No Signers Yet</p>
          <p className="text-xs text-muted-foreground">
            Add the people who need to sign this NDA.
          </p>
        </div>
      ) : (
        <ol className="flex flex-col gap-2">
          {signers.map((signer, index) => {
            const color = ndaSignerColor(index)
            const label = signerLabel(signer, index)
            const count = fieldCounts.get(signer.id) ?? NO_FIELDS
            const active = signer.id === activeSignerId
            const signerIssues = issues.filter(
              (issue) => issue.signerId === signer.id
            )
            const nameIssue = signerIssues.some(
              (issue) => issue.kind === "name"
            )
            const emailIssue = signerIssues.some(
              (issue) => issue.kind === "email"
            )
            const signatureIssue = signerIssues.some(
              (issue) => issue.kind === "signature"
            )
            const detailIssues = signerIssues.filter(
              (issue) => issue.kind !== "signature"
            )

            return (
              <li
                key={signer.id}
                data-nda-signer={signer.id}
                className={cn(
                  "rounded-lg border bg-card text-card-foreground transition-shadow",
                  signerIssues.length > 0 && !active && "border-destructive/50"
                )}
                style={
                  active
                    ? { borderColor: color, boxShadow: `0 0 0 1px ${color}` }
                    : undefined
                }
                onClick={() => onActivate(signer.id)}
                onFocus={() => onActivate(signer.id)}
              >
                <div className="flex items-center gap-2 px-3 pt-2.5">
                  <SignerNumber index={index} color={color} />
                  {editable ? (
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">
                      {label}
                    </span>
                  ) : (
                    <button
                      type="button"
                      aria-pressed={active}
                      className="min-w-0 flex-1 truncate rounded-sm text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => onActivate(signer.id)}
                    >
                      {label}
                    </button>
                  )}
                  {active ? (
                    <span
                      className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                      style={{ color, backgroundColor: `${color}1a` }}
                    >
                      Active
                    </span>
                  ) : null}
                  {editable ? (
                    <div className="flex shrink-0 items-center">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="text-muted-foreground"
                        disabled={index === 0}
                        aria-label={`Move ${label} up`}
                        onClick={() => onMove(signer.id, -1)}
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="text-muted-foreground"
                        disabled={index === signers.length - 1}
                        aria-label={`Move ${label} down`}
                        onClick={() => onMove(signer.id, 1)}
                      >
                        <ArrowDownIcon />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        aria-label={`Remove ${label}`}
                        onClick={(event) => {
                          event.stopPropagation()
                          requestRemove(signer, index)
                        }}
                      >
                        <Trash2Icon />
                      </Button>
                    </div>
                  ) : null}
                </div>

                {editable ? (
                  <div className="grid gap-1.5 px-3 pt-2.5">
                    <Input
                      data-nda-signer-name={signer.id}
                      value={signer.name}
                      maxLength={160}
                      placeholder="Full name"
                      aria-label={`Name of signer ${index + 1}`}
                      aria-invalid={nameIssue || undefined}
                      className="h-8"
                      onChange={(event) =>
                        onChange(signer.id, { name: event.target.value })
                      }
                    />
                    <Input
                      data-nda-signer-email={signer.id}
                      type="email"
                      value={signer.email}
                      maxLength={320}
                      placeholder="Email address"
                      aria-label={`Email of signer ${index + 1}`}
                      aria-invalid={emailIssue || undefined}
                      className="h-8"
                      onChange={(event) =>
                        onChange(signer.id, { email: event.target.value })
                      }
                    />
                    <Input
                      value={signer.role}
                      maxLength={80}
                      placeholder="Role (optional), e.g. Recipient"
                      aria-label={`Role of signer ${index + 1}`}
                      className="h-8"
                      onChange={(event) =>
                        onChange(signer.id, { role: event.target.value })
                      }
                    />
                  </div>
                ) : (
                  <div className="px-3 pt-1 pl-10 text-xs text-muted-foreground">
                    <p
                      className={cn(
                        "truncate",
                        emailIssue && "text-destructive"
                      )}
                    >
                      {signer.email || "No email address"}
                    </p>
                    {signer.role ? (
                      <p className="truncate">{signer.role}</p>
                    ) : null}
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 px-3 pt-2 pb-2.5 text-xs">
                  {count.total > 0 ? (
                    <button
                      type="button"
                      className="rounded-sm text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={(event) => {
                        event.stopPropagation()
                        onShowFields(signer.id)
                      }}
                    >
                      {fieldCountLabel(count.total)}
                    </button>
                  ) : (
                    <span className="text-muted-foreground">No fields yet</span>
                  )}
                  {count.signatures > 0 ? (
                    <span className="flex items-center gap-1 text-success">
                      <CircleCheckIcon className="size-3.5" />
                      Signature placed
                    </span>
                  ) : (
                    <span
                      className={cn(
                        "flex items-center gap-1",
                        signatureIssue ? "text-destructive" : "text-warning"
                      )}
                    >
                      <TriangleAlertIcon className="size-3.5" />
                      Needs a signature field
                    </span>
                  )}
                </div>

                {detailIssues.length > 0 ? (
                  <ul className="flex flex-col gap-1 border-t px-3 py-2 text-xs text-destructive">
                    {detailIssues.map((issue) => (
                      <li key={`${issue.kind}-${issue.message}`}>
                        {issue.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            )
          })}
        </ol>
      )}

      {editable ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap gap-2">
            <Button
              data-nda-add-signer=""
              variant="outline"
              size="sm"
              disabled={atMax}
              onClick={onAdd}
            >
              <UserPlusIcon />
              Add Signer
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!canAddMyself}
              onClick={onAddMyself}
            >
              <UserRoundIcon />
              Add Myself
            </Button>
          </div>
          {atMax ? (
            <p className="text-xs text-muted-foreground">
              An NDA can have up to {NDA_MAX_SIGNERS} signers.
            </p>
          ) : null}
        </div>
      ) : null}

      <Dialog open={removalOpen} onOpenChange={setRemovalOpen}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Remove Signer?</DialogTitle>
            <DialogDescription>
              {removal
                ? `${removal.label} has ${fieldCountLabel(removal.count)} on the document. Removing them deletes ${removal.count === 1 ? "it" : "those fields"} too.`
                : null}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemovalOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (removal) onRemove(removal.id)
                setRemovalOpen(false)
              }}
            >
              Remove Signer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}

function SignerNumber({ index, color }: { index: number; color: string }) {
  return (
    <span
      aria-hidden
      className="flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white tabular-nums"
      style={{ backgroundColor: color }}
    >
      {index + 1}
    </span>
  )
}
