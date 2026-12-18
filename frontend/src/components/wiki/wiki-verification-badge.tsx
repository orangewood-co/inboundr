import { useMemo, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { format, formatDistanceToNow } from "date-fns"
import { BadgeCheckIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { organizationMembersQueryOptions } from "@/lib/queries/organization-members"
import { cn } from "@/lib/utils"
import {
  WIKI_VERIFICATION_INTERVALS,
  removeWikiPageVerification,
  verifyWikiPage,
  wikiKeys,
  type WikiUserDirectory,
  type WikiVerification,
  type WikiVerificationResult,
} from "@/lib/wiki"

const NEVER = "never"

function intervalLabel(days: number | null) {
  if (days === null) return "Never Expires"
  if (days === 7) return "1 Week"
  if (days === 365) return "1 Year"
  if (days % 30 === 0) return `${days / 30} Months`.replace(/^1 Months$/, "1 Month")
  return `${days} Days`
}

function safeDate(value: string | null) {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

interface WikiVerificationBadgeProps {
  pageId: string
  verification: WikiVerification | null
  users: WikiUserDirectory
  currentUserId: string
  /** Space editors: may verify any page and change owner and interval. */
  canManage: boolean
  /** May edit the page (needed for an owner to re-verify). */
  canEdit: boolean
  onChange: (result: WikiVerificationResult) => void
}

/**
 * "Verified" / "Needs review" chip next to the page's edit line, with a
 * popover to verify, change owner and interval, or remove the verification.
 */
export function WikiVerificationBadge({
  pageId,
  verification,
  users,
  currentUserId,
  canManage,
  canEdit,
  onChange,
}: WikiVerificationBadgeProps) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<"verify" | "remove" | null>(null)
  const [ownerUserId, setOwnerUserId] = useState<string>("")
  const [intervalValue, setIntervalValue] = useState<string>("90")

  const isOwner = verification?.ownerUserId === currentUserId
  const canVerify = canManage || (isOwner && canEdit)

  const membersQuery = useQuery({ ...organizationMembersQueryOptions, enabled: open && canManage })
  const members = useMemo(() => {
    const raw: Array<Record<string, unknown>> = Array.isArray(membersQuery.data?.members)
      ? membersQuery.data.members
      : []
    const list = raw
      .filter((member) => typeof member.userId === "string" && member.userId)
      .map((member) => ({
        userId: String(member.userId),
        name: String(member.userName ?? member.userEmail ?? "Unknown"),
      }))
    const owner = verification?.ownerUserId
    if (owner && !list.some((member) => member.userId === owner)) {
      list.unshift({ userId: owner, name: users[owner]?.name ?? "Former member" })
    }
    return list.sort((a, b) => a.name.localeCompare(b.name))
  }, [membersQuery.data, verification?.ownerUserId, users])

  if (!verification && !canManage) return null

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setOwnerUserId(verification?.ownerUserId ?? currentUserId)
      setIntervalValue(
        verification ? (verification.intervalDays === null ? NEVER : String(verification.intervalDays)) : "90"
      )
    }
    setOpen(next)
  }

  const finish = (result: WikiVerificationResult) => {
    onChange(result)
    void queryClient.invalidateQueries({ queryKey: [...wikiKeys.all, "review"] })
  }

  const verify = async () => {
    setBusy("verify")
    try {
      const payload: { ownerUserId?: string; intervalDays?: number | null } = {}
      if (canManage) {
        payload.ownerUserId = ownerUserId || currentUserId
        payload.intervalDays = intervalValue === NEVER ? null : Number(intervalValue)
      }
      finish(await verifyWikiPage(pageId, payload))
      toast.success("Page verified")
      setOpen(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't verify the page")
    } finally {
      setBusy(null)
    }
  }

  const remove = async () => {
    setBusy("remove")
    try {
      finish(await removeWikiPageVerification(pageId))
      toast.success("Verification removed")
      setOpen(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't remove the verification")
    } finally {
      setBusy(null)
    }
  }

  const expired = verification?.state === "expired"
  const verifiedAt = safeDate(verification?.verifiedAt ?? null)
  const expiresAt = safeDate(verification?.expiresAt ?? null)
  const ownerName = verification ? (users[verification.ownerUserId]?.name ?? "a teammate") : ""
  const verifierName = verification?.verifiedByUserId
    ? (users[verification.verifiedByUserId]?.name ?? "a teammate")
    : null

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        {verification ? (
          <button
            type="button"
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium transition-colors",
              expired
                ? "bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-400"
                : "bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-400"
            )}
          >
            {expired ? <ShieldAlertIcon className="size-3.5" /> : <BadgeCheckIcon className="size-3.5" />}
            {expired ? "Needs review" : "Verified"}
          </button>
        ) : (
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs text-muted-foreground opacity-70 transition hover:bg-muted hover:opacity-100"
          >
            <ShieldCheckIcon className="size-3.5" />
            Verify
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0">
        <div className="space-y-1 p-4">
          <p className="text-sm font-semibold">
            {verification ? (expired ? "Verification Expired" : "Verified Page") : "Verify This Page"}
          </p>
          <p className="text-xs text-muted-foreground">
            {verification
              ? [
                  verifiedAt &&
                    `Verified ${formatDistanceToNow(verifiedAt, { addSuffix: true })}${verifierName ? ` by ${verifierName}` : ""}.`,
                  expiresAt
                    ? expired
                      ? `Expired on ${format(expiresAt, "PP")}.`
                      : `Expires on ${format(expiresAt, "PP")}.`
                    : "Doesn't expire.",
                  `Owner: ${ownerName}.`,
                ]
                  .filter(Boolean)
                  .join(" ")
              : "Mark this page as accurate. Its owner is reminded to check it again when the verification expires."}
          </p>
        </div>

        {canManage && (
          <>
            <Separator />
            <div className="grid gap-3 p-4">
              <div className="grid gap-1.5">
                <Label htmlFor={`wiki-verify-owner-${pageId}`}>Owner</Label>
                <Select value={ownerUserId} onValueChange={setOwnerUserId}>
                  <SelectTrigger id={`wiki-verify-owner-${pageId}`} className="w-full">
                    <SelectValue placeholder={membersQuery.isPending ? "Loading…" : "Choose an owner"} />
                  </SelectTrigger>
                  <SelectContent>
                    {members.length === 0 && ownerUserId && (
                      <SelectItem value={ownerUserId}>{users[ownerUserId]?.name ?? "You"}</SelectItem>
                    )}
                    {members.map((member) => (
                      <SelectItem key={member.userId} value={member.userId}>
                        {member.userId === currentUserId ? `${member.name} (You)` : member.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`wiki-verify-interval-${pageId}`}>Verification lasts</Label>
                <Select value={intervalValue} onValueChange={setIntervalValue}>
                  <SelectTrigger id={`wiki-verify-interval-${pageId}`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {WIKI_VERIFICATION_INTERVALS.map((days) => (
                      <SelectItem key={days} value={String(days)}>
                        {intervalLabel(days)}
                      </SelectItem>
                    ))}
                    <SelectItem value={NEVER}>{intervalLabel(null)}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </>
        )}

        {canVerify && (
          <>
            <Separator />
            <div className="flex items-center justify-between gap-2 p-3">
              {verification ? (
                <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void remove()}>
                  {busy === "remove" && <Spinner />}
                  Remove
                </Button>
              ) : (
                <span />
              )}
              <Button size="sm" disabled={busy !== null} onClick={() => void verify()}>
                {busy === "verify" && <Spinner />}
                {verification ? (canManage ? "Save and Verify" : "Verify Again") : "Verify Page"}
              </Button>
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
