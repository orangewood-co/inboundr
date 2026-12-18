import { useEffect, useMemo, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArchiveIcon, LayersIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react"
import { toast } from "sonner"

import { WikiIconPicker } from "@/components/wiki/wiki-icon-picker"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { useSession } from "@/lib/auth-client"
import { organizationMembersQueryOptions } from "@/lib/queries/organization-members"
import { cn, getAvatarColor } from "@/lib/utils"
import {
  archiveWikiSpace,
  createWikiSpace,
  updateWikiSpace,
  wikiKeys,
  type WikiRole,
  type WikiSpace,
  type WikiSpaceMember,
  type WikiSpaceVisibility,
} from "@/lib/wiki"

interface OrgMember {
  userId: string
  name: string
  email: string | null
  image: string | null
}

const ROLE_LABELS: Record<WikiRole, string> = {
  viewer: "Can View",
  editor: "Can Edit",
  admin: "Admin",
}

function MemberAvatar({ member }: { member: OrgMember }) {
  const color = getAvatarColor(member.name)
  return (
    <Avatar size="sm">
      {member.image && <AvatarImage src={member.image} alt={member.name} />}
      <AvatarFallback className={cn(color.bg, color.text)}>{member.name.charAt(0).toUpperCase()}</AvatarFallback>
    </Avatar>
  )
}

/** Create (space = null) or edit a team space, including who can access it. */
export function WikiSpaceDialog({
  open,
  onOpenChange,
  space,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  space: WikiSpace | null
  onSaved?: (space: WikiSpace) => void
}) {
  const queryClient = useQueryClient()
  const { data: session } = useSession()
  const currentUserId = session?.user?.id ?? ""
  const membersQuery = useQuery({ ...organizationMembersQueryOptions, enabled: open })

  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [icon, setIcon] = useState<string | null>(null)
  const [visibility, setVisibility] = useState<WikiSpaceVisibility>("org")
  const [orgRole, setOrgRole] = useState<"viewer" | "editor">("editor")
  const [members, setMembers] = useState<WikiSpaceMember[]>([])
  const [allowPublicLinks, setAllowPublicLinks] = useState(true)
  const [saving, setSaving] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [memberSearch, setMemberSearch] = useState("")
  const [pickerOpen, setPickerOpen] = useState(false)

  const isPersonal = space?.kind === "personal"
  const canAdminister = !space || space.role === "admin"

  useEffect(() => {
    if (!open) return
    setName(space?.name ?? "")
    setDescription(space?.description ?? "")
    setIcon(space?.icon ?? null)
    setVisibility(space?.visibility ?? "org")
    setOrgRole(space?.orgRole ?? "editor")
    setAllowPublicLinks(space?.allowPublicLinks ?? true)
    setMembers(space?.members ?? (currentUserId ? [{ userId: currentUserId, role: "admin" }] : []))
    setMemberSearch("")
  }, [open, space, currentUserId])

  const orgMembers = useMemo<OrgMember[]>(() => {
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

  const memberById = useMemo(() => new Map(orgMembers.map((member) => [member.userId, member])), [orgMembers])
  const addable = useMemo(() => {
    const taken = new Set(members.map((member) => member.userId))
    const needle = memberSearch.trim().toLowerCase()
    return orgMembers
      .filter((member) => !taken.has(member.userId))
      .filter(
        (member) =>
          !needle ||
          member.name.toLowerCase().includes(needle) ||
          (member.email ?? "").toLowerCase().includes(needle)
      )
      .slice(0, 30)
  }, [memberSearch, members, orgMembers])

  async function handleSave() {
    const trimmed = name.trim()
    if (!trimmed) {
      toast.error("Give the space a name")
      return
    }
    if (!isPersonal && !members.some((member) => member.role === "admin")) {
      toast.error("A space needs at least one admin")
      return
    }
    setSaving(true)
    try {
      const payload = {
        name: trimmed,
        description: description.trim() || null,
        icon,
        allowPublicLinks,
        ...(isPersonal ? {} : { visibility, orgRole, members }),
      }
      const result = space ? await updateWikiSpace(space.id, payload) : await createWikiSpace(payload)
      await queryClient.invalidateQueries({ queryKey: wikiKeys.all })
      toast.success(space ? "Space updated" : "Space created")
      onOpenChange(false)
      if (result.space) onSaved?.(result.space)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save the space")
    } finally {
      setSaving(false)
    }
  }

  async function handleArchive() {
    if (!space) return
    if (!window.confirm(`Archive "${space.name}"? Its pages will be hidden from everyone.`)) return
    setArchiving(true)
    try {
      await archiveWikiSpace(space.id)
      await queryClient.invalidateQueries({ queryKey: wikiKeys.all })
      toast.success("Space archived")
      onOpenChange(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to archive the space")
    } finally {
      setArchiving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88svh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader className="border-b px-6 py-4 pr-12">
          <DialogTitle>{space ? "Space Settings" : "Create a Space"}</DialogTitle>
          <DialogDescription>
            {isPersonal
              ? "Your private space. Only you can see its pages."
              : "Spaces group related pages and decide who can read and edit them."}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="wiki-space-name">Name</FieldLabel>
              <div className="flex items-center gap-2">
                <WikiIconPicker onSelect={setIcon} onRemove={() => setIcon(null)} disabled={!canAdminister}>
                  <Button type="button" variant="outline" size="icon" aria-label="Choose icon" className="text-lg">
                    {icon ?? <LayersIcon className="size-4 text-muted-foreground" />}
                  </Button>
                </WikiIconPicker>
                <Input
                  id="wiki-space-name"
                  autoFocus
                  value={name}
                  disabled={!canAdminister}
                  maxLength={80}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="e.g. Sales Playbook"
                />
              </div>
            </Field>
            <Field>
              <FieldLabel htmlFor="wiki-space-description">Description</FieldLabel>
              <Input
                id="wiki-space-description"
                value={description}
                disabled={!canAdminister}
                maxLength={500}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="What lives in this space?"
              />
            </Field>

            {!isPersonal && (
              <>
                <Field>
                  <FieldLabel>Who can access</FieldLabel>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {(
                      [
                        { value: "org", title: "Everyone", description: "All members of your organization" },
                        { value: "restricted", title: "Only Members", description: "People you add below" },
                      ] as const
                    ).map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        disabled={!canAdminister}
                        onClick={() => setVisibility(option.value)}
                        className={cn(
                          "rounded-lg border p-3 text-left transition-colors disabled:opacity-60",
                          visibility === option.value ? "border-primary bg-primary/5" : "hover:bg-muted/50"
                        )}
                      >
                        <p className="text-sm font-medium">{option.title}</p>
                        <p className="text-xs text-muted-foreground">{option.description}</p>
                      </button>
                    ))}
                  </div>
                  {visibility === "org" && (
                    <div className="mt-2 flex items-center justify-between gap-3 rounded-lg bg-muted/40 px-3 py-2">
                      <span className="text-sm text-muted-foreground">Everyone in the organization</span>
                      <Select
                        value={orgRole}
                        disabled={!canAdminister}
                        onValueChange={(value) => setOrgRole(value as "viewer" | "editor")}
                      >
                        <SelectTrigger size="sm" className="w-32">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="viewer">Can View</SelectItem>
                          <SelectItem value="editor">Can Edit</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </Field>

                <Field>
                  <div className="flex items-center justify-between">
                    <FieldLabel>Members</FieldLabel>
                    {canAdminister && (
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
                                value={memberSearch}
                                onChange={(event) => setMemberSearch(event.target.value)}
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
                              addable.map((member) => (
                                <button
                                  key={member.userId}
                                  type="button"
                                  onClick={() => {
                                    setMembers((current) => [...current, { userId: member.userId, role: "editor" }])
                                    setMemberSearch("")
                                  }}
                                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted"
                                >
                                  <MemberAvatar member={member} />
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm">{member.name}</span>
                                    {member.email && (
                                      <span className="block truncate text-xs text-muted-foreground">{member.email}</span>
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
                  <FieldDescription>
                    Members get at least the role you pick here, even when everyone has access.
                  </FieldDescription>
                  <div className="divide-y rounded-lg border">
                    {members.length === 0 ? (
                      <p className="px-3 py-4 text-center text-sm text-muted-foreground">No members yet</p>
                    ) : (
                      members.map((entry) => {
                        const member = memberById.get(entry.userId) ?? {
                          userId: entry.userId,
                          name: "Former member",
                          email: null,
                          image: null,
                        }
                        return (
                          <div key={entry.userId} className="flex items-center gap-2 px-3 py-2">
                            <MemberAvatar member={member} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm">
                                {member.name}
                                {entry.userId === currentUserId && (
                                  <span className="text-muted-foreground"> (you)</span>
                                )}
                              </span>
                              {member.email && (
                                <span className="block truncate text-xs text-muted-foreground">{member.email}</span>
                              )}
                            </span>
                            <Select
                              value={entry.role}
                              disabled={!canAdminister}
                              onValueChange={(value) =>
                                setMembers((current) =>
                                  current.map((item) =>
                                    item.userId === entry.userId ? { ...item, role: value as WikiRole } : item
                                  )
                                )
                              }
                            >
                              <SelectTrigger size="sm" className="w-28">
                                <SelectValue>{ROLE_LABELS[entry.role]}</SelectValue>
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="viewer">Can View</SelectItem>
                                <SelectItem value="editor">Can Edit</SelectItem>
                                <SelectItem value="admin">Admin</SelectItem>
                              </SelectContent>
                            </Select>
                            {canAdminister && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label={`Remove ${member.name}`}
                                onClick={() =>
                                  setMembers((current) => current.filter((item) => item.userId !== entry.userId))
                                }
                              >
                                <XIcon />
                              </Button>
                            )}
                          </div>
                        )
                      })
                    )}
                  </div>
                </Field>
              </>
            )}

            <Field className="flex-row items-start gap-3">
              <div className="flex-1 space-y-1">
                <FieldLabel htmlFor="wiki-space-public-links">Allow public links</FieldLabel>
                <FieldDescription>
                  Editors can share pages with anyone through a read-only link. Turning this off stops every
                  existing link in the space.
                </FieldDescription>
              </div>
              <Switch
                id="wiki-space-public-links"
                checked={allowPublicLinks}
                disabled={!canAdminister}
                onCheckedChange={setAllowPublicLinks}
              />
            </Field>
          </FieldGroup>
        </div>

        <DialogFooter className="flex-row items-center border-t px-6 py-3 sm:justify-between">
          {space && !isPersonal && canAdminister ? (
            <Button
              type="button"
              variant="ghost"
              className="text-destructive hover:text-destructive"
              disabled={archiving || saving}
              onClick={() => void handleArchive()}
            >
              {archiving ? <Spinner /> : <ArchiveIcon />}
              Archive Space
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            {canAdminister && (
              <Button type="button" disabled={saving || archiving} onClick={() => void handleSave()}>
                {saving && <Spinner />}
                {space ? "Save Changes" : "Create Space"}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
