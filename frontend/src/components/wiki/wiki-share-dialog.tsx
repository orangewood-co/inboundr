import { useMemo, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { CopyIcon, GlobeIcon, PlusIcon, RefreshCwIcon, SearchIcon, UsersIcon, XIcon } from "lucide-react"
import { toast } from "sonner"

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { getEmbedOrigin } from "@/lib/env"
import { organizationMembersQueryOptions } from "@/lib/queries/organization-members"
import { cn, copyToClipboard, getAvatarColor } from "@/lib/utils"
import {
  setWikiPageShare,
  setWikiPublicLink,
  wikiKeys,
  wikiSharingQueryOptions,
  type WikiPageSharing,
  type WikiShareRole,
} from "@/lib/wiki"

interface Person {
  userId: string
  name: string
  email: string | null
  image: string | null
}

function PersonAvatar({ person }: { person: Pick<Person, "name" | "image"> }) {
  const color = getAvatarColor(person.name)
  return (
    <Avatar size="sm">
      {person.image && <AvatarImage src={person.image} alt={person.name} />}
      <AvatarFallback className={cn(color.bg, color.text)}>{person.name.charAt(0).toUpperCase()}</AvatarFallback>
    </Avatar>
  )
}

function spaceAccessSummary(space: WikiPageSharing["space"]) {
  if (space.kind === "personal") return "Your private space: only you, plus the people below."
  const name = space.name ?? "its space"
  if (space.visibility === "org") {
    return `Everyone in the organization can ${space.orgRole === "editor" ? "edit" : "view"} pages in ${name}.`
  }
  return `Members of ${name} have access.`
}

/** Who can open a page: its space, people it's shared with, and the public link. */
export function WikiShareDialog({
  pageId,
  open,
  onOpenChange,
}: {
  pageId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const sharingQuery = useQuery({ ...wikiSharingQueryOptions(pageId), enabled: open })
  const sharing = sharingQuery.data
  const canManage = sharing?.canManage ?? false
  const membersQuery = useQuery({ ...organizationMembersQueryOptions, enabled: open && canManage })
  const [pickerOpen, setPickerOpen] = useState(false)
  const [search, setSearch] = useState("")
  const [busy, setBusy] = useState<string | null>(null)

  const people = useMemo<Person[]>(() => {
    const raw = Array.isArray(membersQuery.data?.members) ? membersQuery.data.members : []
    return raw
      .filter((member: Record<string, unknown>) => typeof member.userId === "string" && member.userId)
      .map((member: Record<string, unknown>) => ({
        userId: String(member.userId),
        name: String(member.userName ?? member.userEmail ?? "Unknown"),
        email: member.userEmail ? String(member.userEmail) : null,
        image: member.userImage ? String(member.userImage) : null,
      }))
  }, [membersQuery.data])

  const addable = useMemo(() => {
    const taken = new Set((sharing?.shares ?? []).map((share) => share.userId))
    const needle = search.trim().toLowerCase()
    return people
      .filter((person) => !taken.has(person.userId))
      .filter(
        (person) =>
          !needle || person.name.toLowerCase().includes(needle) || (person.email ?? "").toLowerCase().includes(needle)
      )
      .slice(0, 30)
  }, [people, search, sharing?.shares])

  const apply = async (key: string, action: () => Promise<WikiPageSharing>) => {
    setBusy(key)
    try {
      const next = await action()
      queryClient.setQueryData(wikiSharingQueryOptions(pageId).queryKey, next)
      void queryClient.invalidateQueries({ queryKey: wikiKeys.navigation })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update sharing")
    } finally {
      setBusy(null)
    }
  }

  const publicUrl = sharing?.publicLink.path ? `${getEmbedOrigin()}${sharing.publicLink.path}` : null
  const userName = (userId: string) => sharing?.users[userId]?.name ?? "Former member"

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Share Page</DialogTitle>
          <DialogDescription>
            People you add here can open this page and its sub-pages, even without access to the space.
          </DialogDescription>
        </DialogHeader>

        {!sharing ? (
          <div className="flex justify-center py-10">
            <Spinner className="size-5" />
          </div>
        ) : (
          <div className="space-y-5">
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium">People with Access</h3>
                {canManage && (
                  <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
                    <PopoverTrigger asChild>
                      <Button type="button" variant="outline" size="xs">
                        <PlusIcon />
                        Add People
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-72 p-0">
                      <div className="border-b p-2">
                        <div className="relative">
                          <SearchIcon className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                          <Input
                            autoFocus
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                            placeholder="Search people..."
                            className="h-8 pl-7 text-sm"
                          />
                        </div>
                      </div>
                      <div className="max-h-64 overflow-y-auto p-1">
                        {membersQuery.isPending ? (
                          <div className="flex justify-center py-4">
                            <Spinner className="size-4" />
                          </div>
                        ) : addable.length === 0 ? (
                          <p className="px-2 py-3 text-center text-xs text-muted-foreground">No one else to add</p>
                        ) : (
                          addable.map((person) => (
                            <button
                              key={person.userId}
                              type="button"
                              onClick={() => {
                                setPickerOpen(false)
                                setSearch("")
                                void apply(person.userId, () => setWikiPageShare(pageId, person.userId, "viewer"))
                              }}
                              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted"
                            >
                              <PersonAvatar person={person} />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm">{person.name}</span>
                                {person.email && (
                                  <span className="block truncate text-xs text-muted-foreground">{person.email}</span>
                                )}
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    </PopoverContent>
                  </Popover>
                )}
              </div>

              <div className="flex items-start gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                <UsersIcon className="mt-0.5 size-3.5 shrink-0" />
                {spaceAccessSummary(sharing.space)}
              </div>

              <div className="divide-y rounded-md border">
                {sharing.shares.length === 0 && sharing.inherited.length === 0 ? (
                  <p className="px-3 py-4 text-center text-sm text-muted-foreground">Not shared with anyone else</p>
                ) : (
                  <>
                    {sharing.shares.map((share) => {
                      const user = sharing.users[share.userId]
                      return (
                        <div key={share.userId} className="flex items-center gap-2 px-3 py-2">
                          <PersonAvatar person={{ name: userName(share.userId), image: user?.image ?? null }} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm">{userName(share.userId)}</span>
                            {user?.email && <span className="block truncate text-xs text-muted-foreground">{user.email}</span>}
                          </span>
                          {canManage ? (
                            <>
                              <Select
                                value={share.role}
                                disabled={busy === share.userId}
                                onValueChange={(value) =>
                                  void apply(share.userId, () =>
                                    setWikiPageShare(pageId, share.userId, value as WikiShareRole)
                                  )
                                }
                              >
                                <SelectTrigger size="sm" className="w-28">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="viewer">Can View</SelectItem>
                                  <SelectItem value="editor">Can Edit</SelectItem>
                                </SelectContent>
                              </Select>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label={`Remove ${userName(share.userId)}`}
                                disabled={busy === share.userId}
                                onClick={() => void apply(share.userId, () => setWikiPageShare(pageId, share.userId, null))}
                              >
                                <XIcon />
                              </Button>
                            </>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {share.role === "editor" ? "Can Edit" : "Can View"}
                            </span>
                          )}
                        </div>
                      )
                    })}
                    {sharing.inherited.map((share) => (
                      <div key={`${share.pageId}-${share.userId}`} className="flex items-center gap-2 px-3 py-2">
                        <PersonAvatar
                          person={{ name: userName(share.userId), image: sharing.users[share.userId]?.image ?? null }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm">{userName(share.userId)}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            Through {share.pageTitle.trim() || "Untitled"}
                          </span>
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {share.role === "editor" ? "Can Edit" : "Can View"}
                        </span>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </section>

            <section className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <GlobeIcon className="size-4 text-muted-foreground" />
                  <h3 className="text-sm font-medium">Public Link</h3>
                </div>
                {canManage && sharing.space.allowPublicLinks && (
                  <Switch
                    checked={sharing.publicLink.enabled}
                    disabled={busy === "public"}
                    aria-label="Public link"
                    onCheckedChange={(enabled) => void apply("public", () => setWikiPublicLink(pageId, { enabled }))}
                  />
                )}
              </div>
              {!sharing.space.allowPublicLinks ? (
                <p className="text-xs text-muted-foreground">Public links are turned off for this space by its admins.</p>
              ) : sharing.publicLink.enabled ? (
                <>
                  <p className="text-xs text-muted-foreground">
                    Anyone with the link can read this page (not its sub-pages or comments) without signing in.
                  </p>
                  {publicUrl && (
                    <div className="flex items-center gap-2">
                      <Input readOnly value={publicUrl} className="h-8 text-xs" onFocus={(event) => event.target.select()} />
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        aria-label="Copy link"
                        onClick={() => copyToClipboard(publicUrl, "Link copied")}
                      >
                        <CopyIcon />
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        aria-label="Replace link"
                        title="Replace the link (the old one stops working)"
                        disabled={busy === "public"}
                        onClick={() => {
                          if (!window.confirm("Replace the link? The current link will stop working.")) return
                          void apply("public", () => setWikiPublicLink(pageId, { enabled: true, reset: true }))
                        }}
                      >
                        <RefreshCwIcon />
                      </Button>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {canManage
                    ? "Turn on to let anyone with the link read this page without signing in."
                    : "Off. Editors of this space can turn it on."}
                </p>
              )}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
