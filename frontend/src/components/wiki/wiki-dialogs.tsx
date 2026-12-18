import { useEffect, useMemo, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { formatDistanceToNow } from "date-fns"
import { FileTextIcon, RotateCcwIcon, SearchIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"
import {
  buildWikiTree,
  createWikiTemplate,
  deleteWikiPage,
  restoreWikiPage,
  searchWikiPages,
  wikiKeys,
  wikiNavigationQueryOptions,
  wikiPageTitle,
  wikiTrashQueryOptions,
  type WikiSearchResult,
  type WikiTreeNode,
} from "@/lib/wiki"

function relativeTime(value: string | null | undefined) {
  if (!value) return ""
  try {
    return formatDistanceToNow(new Date(value), { addSuffix: true })
  } catch {
    return ""
  }
}

// ---------------------------------------------------------------------------
// Trash
// ---------------------------------------------------------------------------

export function WikiTrashDialog({
  open,
  onOpenChange,
  onRestored,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onRestored?: (pageId: string) => void
}) {
  const queryClient = useQueryClient()
  const trashQuery = useQuery({ ...wikiTrashQueryOptions, enabled: open })
  const navigationQuery = useQuery({ ...wikiNavigationQueryOptions, enabled: open })
  // Deleting for good is for space admins; editors can only restore.
  const adminSpaceIds = useMemo(
    () => new Set((navigationQuery.data?.spaces ?? []).filter((space) => space.role === "admin").map((space) => space.id)),
    [navigationQuery.data]
  )
  const [busyId, setBusyId] = useState<string | null>(null)
  const [filter, setFilter] = useState("")

  const pages = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    const all = trashQuery.data?.pages ?? []
    return needle ? all.filter((page) => wikiPageTitle(page).toLowerCase().includes(needle)) : all
  }, [filter, trashQuery.data])

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: wikiKeys.trash }),
      queryClient.invalidateQueries({ queryKey: wikiKeys.navigation }),
    ])
  }

  async function handleRestore(pageId: string) {
    setBusyId(pageId)
    try {
      await restoreWikiPage(pageId)
      await refresh()
      void queryClient.invalidateQueries({ queryKey: wikiKeys.page(pageId) })
      toast.success("Page restored")
      onRestored?.(pageId)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to restore the page")
    } finally {
      setBusyId(null)
    }
  }

  async function handleDelete(pageId: string, title: string) {
    if (!window.confirm(`Permanently delete "${title}" and its sub-pages? This can't be undone.`)) return
    setBusyId(pageId)
    try {
      await deleteWikiPage(pageId)
      await refresh()
      toast.success("Page deleted")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete the page")
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[80svh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader className="border-b px-5 py-4 pr-12">
          <DialogTitle>Trash</DialogTitle>
          <DialogDescription>
            Restore pages, or delete them for good (space admins only). Sub-pages come back with their parent.
          </DialogDescription>
        </DialogHeader>
        <div className="border-b px-5 py-3">
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter by title..." className="pl-8" />
          </div>
        </div>
        <div className="min-h-48 flex-1 overflow-y-auto p-2">
          {trashQuery.isPending ? (
            <div className="flex justify-center py-12">
              <Spinner className="size-5" />
            </div>
          ) : pages.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-muted-foreground">
              <Trash2Icon className="size-6 opacity-50" />
              {filter ? "No trashed pages match." : "The Trash Is Empty"}
            </div>
          ) : (
            pages.map((page) => {
              const by = page.trashedByUserId ? trashQuery.data?.users[page.trashedByUserId]?.name : null
              return (
                <div key={page.id} className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-muted/50">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-background text-sm">
                    {page.icon ?? <FileTextIcon className="size-4 text-muted-foreground" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{wikiPageTitle(page)}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {page.spaceIcon ? `${page.spaceIcon} ` : ""}
                      {page.spaceName} · Deleted {relativeTime(page.trashedAt)}
                      {by ? ` by ${by}` : ""}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Restore"
                    disabled={busyId === page.id}
                    onClick={() => void handleRestore(page.id)}
                  >
                    {busyId === page.id ? <Spinner /> : <RotateCcwIcon />}
                  </Button>
                  {adminSpaceIds.has(page.spaceId) && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Delete forever"
                      className="hover:text-destructive"
                      disabled={busyId === page.id}
                      onClick={() => void handleDelete(page.id, wikiPageTitle(page))}
                    >
                      <Trash2Icon />
                    </Button>
                  )}
                </div>
              )
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

function highlight(text: string, query: string) {
  const needle = query.trim()
  if (!needle) return text
  const index = text.toLowerCase().indexOf(needle.toLowerCase())
  if (index < 0) return text
  return (
    <>
      {text.slice(0, index)}
      <mark className="rounded-sm bg-yellow-200/70 px-0.5 text-foreground dark:bg-yellow-500/30">
        {text.slice(index, index + needle.length)}
      </mark>
      {text.slice(index + needle.length)}
    </>
  )
}

export function WikiSearchDialog({
  open,
  onOpenChange,
  onOpenPage,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenPage: (pageId: string) => void
}) {
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<WikiSearchResult[]>([])
  const [loading, setLoading] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)

  useEffect(() => {
    if (open) setQuery("")
  }, [open])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    const timer = window.setTimeout(() => {
      searchWikiPages(query.trim(), 20)
        .then((data) => {
          if (cancelled) return
          setResults(data.pages)
          setActiveIndex(0)
        })
        .catch(() => !cancelled && setResults([]))
        .finally(() => !cancelled && setLoading(false))
    }, 150)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, query])

  function choose(result: WikiSearchResult | undefined) {
    if (!result) return
    onOpenChange(false)
    onOpenPage(result.id)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[15%] flex max-h-[70svh] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogHeader className="sr-only">
          <DialogTitle>Search the Wiki</DialogTitle>
          <DialogDescription>Find pages by title or content</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2 border-b px-4">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault()
                setActiveIndex((index) => Math.min(index + 1, Math.max(results.length - 1, 0)))
              } else if (event.key === "ArrowUp") {
                event.preventDefault()
                setActiveIndex((index) => Math.max(index - 1, 0))
              } else if (event.key === "Enter") {
                event.preventDefault()
                choose(results[activeIndex])
              }
            }}
            placeholder="Search pages..."
            className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          {loading && <Spinner className="size-4 text-muted-foreground" />}
        </div>
        <div className="min-h-32 flex-1 overflow-y-auto p-2">
          {!query.trim() && results.length > 0 && (
            <p className="px-3 pb-1 pt-1 text-[11px] font-medium text-muted-foreground">Recently Edited</p>
          )}
          {results.length === 0 && !loading ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {query.trim() ? "No pages match your search." : "No pages yet."}
            </p>
          ) : (
            results.map((result, index) => (
              <button
                key={result.id}
                type="button"
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(result)}
                className={cn(
                  "flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left",
                  index === activeIndex && "bg-muted"
                )}
              >
                <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border bg-background text-sm">
                  {result.icon ?? <FileTextIcon className="size-3.5 text-muted-foreground" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {highlight(wikiPageTitle(result), query)}
                  </span>
                  {result.matchedIn === "content" && result.snippet ? (
                    <span className="line-clamp-2 text-xs text-muted-foreground">{highlight(result.snippet, query)}</span>
                  ) : (
                    <span className="block truncate text-xs text-muted-foreground">
                      {result.spaceIcon ? `${result.spaceIcon} ` : ""}
                      {result.spaceName} · Edited {relativeTime(result.lastEditedAt)}
                    </span>
                  )}
                </span>
              </button>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Move
// ---------------------------------------------------------------------------

interface MoveOption {
  key: string
  spaceId: string
  parentId: string | null
  label: string
  icon: string | null
  depth: number
  isSpace: boolean
}

export function WikiMoveDialog({
  pageId,
  onOpenChange,
  onMove,
}: {
  /** The page being moved; null closes the dialog. */
  pageId: string | null
  onOpenChange: (open: boolean) => void
  onMove: (pageId: string, target: { spaceId: string; parentId: string | null }) => void
}) {
  const navigationQuery = useQuery({ ...wikiNavigationQueryOptions, enabled: pageId !== null })
  const [filter, setFilter] = useState("")

  useEffect(() => {
    if (pageId) setFilter("")
  }, [pageId])

  const options = useMemo<MoveOption[]>(() => {
    const navigation = navigationQuery.data
    if (!navigation || !pageId) return []
    const forest = buildWikiTree(navigation.pages)
    const result: MoveOption[] = []
    const walk = (nodes: WikiTreeNode[], spaceId: string, depth: number) => {
      for (const node of nodes) {
        // Can't move a page into itself or its own sub-pages.
        if (node.id === pageId) continue
        result.push({
          key: node.id,
          spaceId,
          parentId: node.id,
          label: wikiPageTitle(node),
          icon: node.icon,
          depth,
          isSpace: false,
        })
        walk(node.children, spaceId, depth + 1)
      }
    }
    for (const space of navigation.spaces) {
      if (space.role === "viewer") continue
      result.push({
        key: `space:${space.id}`,
        spaceId: space.id,
        parentId: null,
        label: space.name,
        icon: space.icon,
        depth: 0,
        isSpace: true,
      })
      walk(forest.get(space.id) ?? [], space.id, 1)
    }
    const needle = filter.trim().toLowerCase()
    return needle ? result.filter((option) => option.label.toLowerCase().includes(needle)) : result
  }, [filter, navigationQuery.data, pageId])

  return (
    <Dialog open={pageId !== null} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[75svh] flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
        <DialogHeader className="border-b px-5 py-4 pr-12">
          <DialogTitle>Move Page To</DialogTitle>
          <DialogDescription>Pick a space or a page to nest it under. Sub-pages move along.</DialogDescription>
        </DialogHeader>
        <div className="border-b px-5 py-3">
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input autoFocus value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Find a space or page..." className="pl-8" />
          </div>
        </div>
        <div className="min-h-40 flex-1 overflow-y-auto p-2">
          {navigationQuery.isPending ? (
            <div className="flex justify-center py-10">
              <Spinner className="size-5" />
            </div>
          ) : options.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">Nothing matches.</p>
          ) : (
            options.map((option) => (
              <button
                key={option.key}
                type="button"
                onClick={() => {
                  if (!pageId) return
                  onMove(pageId, { spaceId: option.spaceId, parentId: option.parentId })
                  onOpenChange(false)
                }}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted",
                  option.isSpace && "mt-1 font-medium"
                )}
                style={{ paddingLeft: filter ? 8 : 8 + option.depth * 14 }}
              >
                <span className="flex size-5 shrink-0 items-center justify-center text-sm">
                  {option.icon ?? <FileTextIcon className="size-3.5 text-muted-foreground" />}
                </span>
                <span className="truncate">{option.label}</span>
                {option.isSpace && <span className="ml-auto text-[11px] font-normal text-muted-foreground">Top Level</span>}
              </button>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Save as template
// ---------------------------------------------------------------------------

export function WikiSaveTemplateDialog({
  page,
  onOpenChange,
}: {
  page: { id: string; title: string } | null
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!page) return
    setName(page.title || "")
    setDescription("")
  }, [page])

  async function handleSave() {
    if (!page) return
    if (!name.trim()) {
      toast.error("Give the template a name")
      return
    }
    setSaving(true)
    try {
      await createWikiTemplate({ pageId: page.id, name: name.trim(), description: description.trim() })
      await queryClient.invalidateQueries({ queryKey: wikiKeys.templates })
      toast.success("Template saved. Your team can now start pages from it.")
      onOpenChange(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save the template")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={page !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Save as Template</DialogTitle>
          <DialogDescription>
            Everyone in your organization will be able to see this page&apos;s current content and start new pages
            from it, even if the page itself is private.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="wiki-template-name">Name</FieldLabel>
            <Input id="wiki-template-name" autoFocus value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="wiki-template-description">Description</FieldLabel>
            <Input
              id="wiki-template-description"
              value={description}
              maxLength={240}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="When should people use it?"
            />
          </Field>
        </FieldGroup>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" disabled={saving} onClick={() => void handleSave()}>
            {saving && <Spinner />}
            Save Template
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
