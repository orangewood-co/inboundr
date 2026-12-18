import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import {
  ChevronRightIcon,
  FileTextIcon,
  FileUpIcon,
  HomeIcon,
  LayersIcon,
  MoreHorizontalIcon,
  PanelLeftOpenIcon,
  PlusIcon,
  SearchIcon,
  Settings2Icon,
  StarIcon,
  Trash2Icon,
} from "lucide-react"

import { AppLayout } from "@/components/app-layout"
import { SiteHeader, type BreadcrumbSegment } from "@/components/site-header"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { WikiMoveDialog, WikiSaveTemplateDialog, WikiSearchDialog, WikiTrashDialog } from "@/components/wiki/wiki-dialogs"
import { WikiImportDialog, type WikiImportTarget } from "@/components/wiki/wiki-import-dialog"
import { WikiPageTree } from "@/components/wiki/wiki-page-tree"
import { WikiSpaceDialog } from "@/components/wiki/wiki-space-dialog"
import { useWikiActions } from "@/components/wiki/use-wiki-actions"
import { cn } from "@/lib/utils"
import {
  allNavigationPages,
  buildWikiTree,
  wikiNavigationQueryOptions,
  wikiPageTitle,
  type WikiNavigation,
  type WikiSpace,
  type WikiTreeNode,
} from "@/lib/wiki"

// ---------------------------------------------------------------------------
// Shell context: lets pages open the shared dialogs
// ---------------------------------------------------------------------------

interface WikiShellContextValue {
  navigation: WikiNavigation | undefined
  openSearch: () => void
  openTrash: () => void
  openSpaceDialog: (space: WikiSpace | null) => void
  openMoveDialog: (pageId: string) => void
  openSaveTemplate: (page: { id: string; title: string }) => void
  openImport: (target: WikiImportTarget) => void
  /** Creates a page at the top of the given space (or the best default). */
  createPageIn: (spaceId?: string | null, parentId?: string | null, templateId?: string) => void
}

const WikiShellContext = createContext<WikiShellContextValue | null>(null)

export function useWikiShell() {
  const value = useContext(WikiShellContext)
  if (!value) throw new Error("useWikiShell must be used inside WikiShell")
  return value
}

// ---------------------------------------------------------------------------
// Persisted sidebar state (per browser)
// ---------------------------------------------------------------------------

function usePersistentSet(storageKey: string) {
  const [value, setValue] = useState<Set<string>>(() => {
    try {
      const raw = window.localStorage.getItem(storageKey)
      return new Set(raw ? (JSON.parse(raw) as string[]) : [])
    } catch {
      return new Set()
    }
  })

  const update = useCallback(
    (updater: (current: Set<string>) => Set<string>) => {
      setValue((current) => {
        const next = updater(current)
        try {
          window.localStorage.setItem(storageKey, JSON.stringify([...next].slice(-500)))
        } catch {
          // Storage can be unavailable (private mode); the state still works in memory.
        }
        return next
      })
    },
    [storageKey]
  )

  return [value, update] as const
}

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------

function SidebarLink({
  icon: Icon,
  label,
  onClick,
  active,
}: {
  icon: typeof HomeIcon
  label: string
  onClick: () => void
  active?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex h-7 w-full items-center gap-2 rounded-md px-2 text-[13px] text-muted-foreground hover:bg-muted/60 hover:text-foreground",
        active && "bg-muted font-medium text-foreground"
      )}
    >
      <Icon className="size-3.5" />
      {label}
    </button>
  )
}

/** A read-only tree row for pages shared with the user (no drag, move or trash). */
function SharedTreeItem({
  node,
  depth,
  activePageId,
  expanded,
  onToggle,
  onNavigate,
}: {
  node: WikiTreeNode
  depth: number
  activePageId: string | null
  expanded: Set<string>
  onToggle: (pageId: string) => void
  onNavigate?: () => void
}) {
  const open = expanded.has(node.id)
  return (
    <div>
      <div
        className={cn(
          "flex h-7 items-center gap-1 rounded-md pr-2 text-[13px] text-muted-foreground hover:bg-muted/60 hover:text-foreground",
          node.id === activePageId && "bg-muted font-medium text-foreground"
        )}
        style={{ paddingLeft: 4 + depth * 12 }}
      >
        <button
          type="button"
          aria-label={open ? "Collapse" : "Expand"}
          onClick={() => onToggle(node.id)}
          className={cn(
            "flex size-5 shrink-0 items-center justify-center rounded hover:bg-muted",
            node.children.length === 0 && "invisible"
          )}
        >
          <ChevronRightIcon className={cn("size-3 transition-transform", open && "rotate-90")} />
        </button>
        <Link
          to="/wiki/$pageId"
          params={{ pageId: node.id }}
          onClick={onNavigate}
          className="flex min-w-0 flex-1 items-center gap-1.5"
        >
          <span className="flex size-4 shrink-0 items-center justify-center text-sm">
            {node.icon ?? <FileTextIcon className="size-3.5" />}
          </span>
          <span className="truncate">{wikiPageTitle(node)}</span>
        </Link>
      </div>
      {open &&
        node.children.map((child) => (
          <SharedTreeItem
            key={child.id}
            node={child}
            depth={depth + 1}
            activePageId={activePageId}
            expanded={expanded}
            onToggle={onToggle}
            onNavigate={onNavigate}
          />
        ))}
    </div>
  )
}

/** The shell remounts with each page; keep the tree's scroll position across them. */
let sidebarScrollTop = 0

function WikiSidebar({ activePageId, onNavigate }: { activePageId: string | null; onNavigate?: () => void }) {
  const navigate = useNavigate()
  const shell = useWikiShell()
  const actions = useWikiActions()
  const navigation = shell.navigation
  const [expanded, updateExpanded] = usePersistentSet("inboundr.wiki.expandedPages")
  const [collapsedSpaces, updateCollapsedSpaces] = usePersistentSet("inboundr.wiki.collapsedSpaces")

  const forest = useMemo(() => buildWikiTree(navigation?.pages ?? []), [navigation?.pages])
  const pageById = useMemo(
    () => new Map(allNavigationPages(navigation).map((page) => [page.id, page])),
    [navigation]
  )
  // Shared pages hang off parents the user can't see: their roots are one list.
  const sharedRoots = useMemo(
    () => [...buildWikiTree(navigation?.shared.pages ?? []).values()].flat().sort((a, b) => a.title.localeCompare(b.title)),
    [navigation?.shared.pages]
  )
  const favoriteIds = useMemo(() => new Set(navigation?.favoritePageIds ?? []), [navigation?.favoritePageIds])

  // Reveal the open page: expand its ancestors and its space.
  useEffect(() => {
    if (!activePageId) return
    const page = pageById.get(activePageId)
    if (!page) return
    const ancestors: string[] = []
    let cursor = page.parentId
    while (cursor) {
      ancestors.push(cursor)
      cursor = pageById.get(cursor)?.parentId ?? null
    }
    updateExpanded((current) =>
      ancestors.every((id) => current.has(id)) ? current : new Set([...current, ...ancestors])
    )
    updateCollapsedSpaces((current) => {
      if (!current.has(page.spaceId)) return current
      const next = new Set(current)
      next.delete(page.spaceId)
      return next
    })
  }, [activePageId, pageById, updateCollapsedSpaces, updateExpanded])

  const toggleExpanded = useCallback(
    (pageId: string, open?: boolean) =>
      updateExpanded((current) => {
        const next = new Set(current)
        const shouldOpen = open ?? !next.has(pageId)
        if (shouldOpen) next.add(pageId)
        else next.delete(pageId)
        return next
      }),
    [updateExpanded]
  )

  const go = (to: () => void) => {
    to()
    onNavigate?.()
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-0.5 p-2">
        <SidebarLink icon={SearchIcon} label="Search" onClick={() => go(shell.openSearch)} />
        <SidebarLink
          icon={HomeIcon}
          label="Wiki Home"
          active={activePageId === null}
          onClick={() => go(() => void navigate({ to: "/wiki" }))}
        />
        <SidebarLink icon={Trash2Icon} label="Trash" onClick={() => go(shell.openTrash)} />
      </div>

      <div
        ref={(element) => {
          if (element && !onNavigate) element.scrollTop = sidebarScrollTop
        }}
        onScroll={(event) => {
          if (!onNavigate) sidebarScrollTop = event.currentTarget.scrollTop
        }}
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-4"
      >
        {!navigation ? (
          <div className="space-y-2 px-2 pt-2">
            {Array.from({ length: 6 }).map((_, index) => (
              <Skeleton key={index} className="h-5 w-full" />
            ))}
          </div>
        ) : (
          <>
            {navigation.favoritePageIds.length > 0 && (
              <section className="mb-3">
                <p className="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70">
                  Favorites
                </p>
                {navigation.favoritePageIds.map((id) => {
                  const page = pageById.get(id)
                  if (!page) return null
                  return (
                    <Link
                      key={id}
                      to="/wiki/$pageId"
                      params={{ pageId: id }}
                      onClick={onNavigate}
                      className={cn(
                        "flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                        id === activePageId && "bg-muted font-medium text-foreground"
                      )}
                    >
                      <span className="flex size-4 shrink-0 items-center justify-center text-sm">
                        {page.icon ?? <StarIcon className="size-3.5" />}
                      </span>
                      <span className="truncate">{wikiPageTitle(page)}</span>
                    </Link>
                  )
                })}
              </section>
            )}

            <WikiPageTree
              spaces={navigation.spaces}
              forest={forest}
              activePageId={activePageId}
              expanded={expanded}
              onToggleExpanded={toggleExpanded}
              favoriteIds={favoriteIds}
              collapsedSpaces={collapsedSpaces}
              callbacks={{
                onCreateChild: (spaceId, parentId) => {
                  if (parentId) toggleExpanded(parentId, true)
                  shell.createPageIn(spaceId, parentId)
                  onNavigate?.()
                },
                onDuplicate: (pageId) => void actions.duplicatePage(pageId),
                onTrash: (pageId) => void actions.trashPage(pageId, { currentPageId: activePageId }),
                onMoveDialog: shell.openMoveDialog,
                onToggleFavorite: (pageId, favorite) => void actions.toggleFavorite(pageId, favorite),
                onDropPage: (pageId, target) => void actions.movePage(pageId, target),
              }}
              renderSpaceHeader={(space) => {
                const collapsed = collapsedSpaces.has(space.id)
                return (
                  <div className="group/space flex h-7 items-center gap-1 rounded-md pr-1 hover:bg-muted/40">
                    <button
                      type="button"
                      onClick={() =>
                        updateCollapsedSpaces((current) => {
                          const next = new Set(current)
                          if (next.has(space.id)) next.delete(space.id)
                          else next.add(space.id)
                          return next
                        })
                      }
                      className="flex min-w-0 flex-1 items-center gap-1.5 px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/80 hover:text-foreground"
                    >
                      <ChevronRightIcon className={cn("size-3 shrink-0 transition-transform", !collapsed && "rotate-90")} />
                      <span className="shrink-0 text-xs normal-case">{space.icon ?? ""}</span>
                      <span className="truncate">{space.name}</span>
                    </button>
                    <div className="flex items-center opacity-0 transition-opacity group-hover/space:opacity-100 has-[[data-state=open]]:opacity-100">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            aria-label={`${space.name} actions`}
                            className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            <MoreHorizontalIcon className="size-3.5" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="w-44">
                          {space.role !== "viewer" && (
                            <DropdownMenuItem onSelect={() => shell.createPageIn(space.id, null)}>
                              <PlusIcon />
                              New Page
                            </DropdownMenuItem>
                          )}
                          {space.role !== "viewer" && (
                            <DropdownMenuItem
                              onSelect={() => shell.openImport({ spaceId: space.id, parentId: null, label: space.name })}
                            >
                              <FileUpIcon />
                              Import...
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem onSelect={() => shell.openSpaceDialog(space)}>
                            <Settings2Icon />
                            {space.role === "admin" ? "Space Settings" : "Space Details"}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      {space.role !== "viewer" && (
                        <button
                          type="button"
                          aria-label={`New page in ${space.name}`}
                          onClick={() => {
                            shell.createPageIn(space.id, null)
                            onNavigate?.()
                          }}
                          className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          <PlusIcon className="size-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                )
              }}
            />
            {sharedRoots.length > 0 ? (
              <section className="mt-3">
                <p className="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70">
                  Shared with Me
                </p>
                {sharedRoots.map((node) => (
                  <SharedTreeItem
                    key={node.id}
                    node={node}
                    depth={0}
                    activePageId={activePageId}
                    expanded={expanded}
                    onToggle={toggleExpanded}
                    onNavigate={onNavigate}
                  />
                ))}
              </section>
            ) : null}
          </>
        )}
      </div>

      <div className="border-t p-2">
        <SidebarLink icon={LayersIcon} label="New Space" onClick={() => go(() => shell.openSpaceDialog(null))} />
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

export function WikiShell({
  activePageId,
  breadcrumbs,
  headerActions,
  children,
}: {
  activePageId: string | null
  breadcrumbs?: BreadcrumbSegment[]
  headerActions?: React.ReactNode
  children: React.ReactNode
}) {
  const navigationQuery = useQuery(wikiNavigationQueryOptions)
  const actions = useWikiActions()
  const [searchOpen, setSearchOpen] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [spaceDialog, setSpaceDialog] = useState<{ open: boolean; space: WikiSpace | null }>({
    open: false,
    space: null,
  })
  const [movePageId, setMovePageId] = useState<string | null>(null)
  const [templatePage, setTemplatePage] = useState<{ id: string; title: string } | null>(null)
  const [importTarget, setImportTarget] = useState<WikiImportTarget | null>(null)
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)

  const navigation = navigationQuery.data

  const createPageIn = useCallback(
    (spaceId?: string | null, parentId?: string | null, templateId?: string) => {
      const spaces = navigation?.spaces ?? []
      // Default: the private space, else the first space the user can edit.
      const fallback =
        spaces.find((space) => space.kind === "personal") ?? spaces.find((space) => space.role !== "viewer")
      const target = spaceId ?? fallback?.id
      if (!target) return
      void actions.createPage({ spaceId: target, parentId: parentId ?? null, templateId }).catch(() => {})
    },
    [actions, navigation?.spaces]
  )

  // Cmd/Ctrl+Shift+K searches Wiki pages (Cmd/Ctrl+K stays the global search).
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault()
        setSearchOpen(true)
      }
    }
    window.addEventListener("keydown", handler)
    return () => window.removeEventListener("keydown", handler)
  }, [])

  const contextValue = useMemo<WikiShellContextValue>(
    () => ({
      navigation,
      openSearch: () => setSearchOpen(true),
      openTrash: () => setTrashOpen(true),
      openSpaceDialog: (space) => setSpaceDialog({ open: true, space }),
      openMoveDialog: setMovePageId,
      openSaveTemplate: setTemplatePage,
      openImport: setImportTarget,
      createPageIn,
    }),
    [createPageIn, navigation]
  )

  return (
    <AppLayout>
      <WikiShellContext.Provider value={contextValue}>
        <SiteHeader
          breadcrumbs={breadcrumbs ?? [{ label: "Wiki" }]}
          actions={headerActions}
          leadingActions={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="md:hidden"
              aria-label="Open Wiki navigation"
              onClick={() => setMobileSidebarOpen(true)}
            >
              <PanelLeftOpenIcon />
            </Button>
          }
        />
        <div className="flex min-h-0 flex-1">
          <aside className="hidden w-64 shrink-0 border-r bg-sidebar/40 md:block">
            <WikiSidebar activePageId={activePageId} />
          </aside>
          <main className="min-w-0 flex-1 overflow-y-auto" id="wiki-scroll-container">
            {navigationQuery.isError ? (
              <div className="flex flex-col items-center gap-2 px-6 py-24 text-center">
                <FileTextIcon className="size-8 text-muted-foreground/50" />
                <p className="font-medium">Couldn&apos;t Load the Wiki</p>
                <p className="text-sm text-muted-foreground">{navigationQuery.error.message}</p>
                <Button variant="outline" size="sm" onClick={() => void navigationQuery.refetch()}>
                  Try Again
                </Button>
              </div>
            ) : (
              children
            )}
          </main>
        </div>

        <Sheet open={mobileSidebarOpen} onOpenChange={setMobileSidebarOpen}>
          <SheetContent side="left" className="w-72 p-0">
            <SheetHeader className="border-b px-4 py-3">
              <SheetTitle>Wiki</SheetTitle>
              <SheetDescription className="sr-only">Spaces and pages</SheetDescription>
            </SheetHeader>
            <div className="min-h-0 flex-1">
              <WikiSidebar activePageId={activePageId} onNavigate={() => setMobileSidebarOpen(false)} />
            </div>
          </SheetContent>
        </Sheet>

        <WikiSearchDialog open={searchOpen} onOpenChange={setSearchOpen} onOpenPage={actions.openPage} />
        <WikiTrashDialog open={trashOpen} onOpenChange={setTrashOpen} onRestored={actions.openPage} />
        <WikiSpaceDialog
          open={spaceDialog.open}
          space={spaceDialog.space}
          onOpenChange={(open) => setSpaceDialog((current) => ({ ...current, open }))}
        />
        <WikiMoveDialog
          pageId={movePageId}
          onOpenChange={(open) => !open && setMovePageId(null)}
          onMove={(pageId, target) => void actions.movePage(pageId, target)}
        />
        <WikiSaveTemplateDialog page={templatePage} onOpenChange={(open) => !open && setTemplatePage(null)} />
        <WikiImportDialog target={importTarget} onOpenChange={(open) => !open && setImportTarget(null)} />
      </WikiShellContext.Provider>
    </AppLayout>
  )
}
