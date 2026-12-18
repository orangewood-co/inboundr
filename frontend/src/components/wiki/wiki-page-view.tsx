import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { formatDistanceToNow } from "date-fns"
import {
  AlertTriangleIcon,
  CheckIcon,
  CloudOffIcon,
  CopyIcon,
  EyeIcon,
  FileTextIcon,
  FolderInputIcon,
  HistoryIcon,
  LayoutTemplateIcon,
  LinkIcon,
  MoreHorizontalIcon,
  RotateCcwIcon,
  SmilePlusIcon,
  StarIcon,
  Trash2Icon,
} from "lucide-react"
import { toast } from "sonner"

import { WikiEditor, type WikiEditorHandle } from "@/components/wiki/wiki-editor"
import { WikiHistorySheet } from "@/components/wiki/wiki-history-sheet"
import { WikiIconPicker } from "@/components/wiki/wiki-icon-picker"
import { WikiBacklinks, WikiChildPages, WikiTemplateStarter } from "@/components/wiki/wiki-page-sections"
import { WikiShell, useWikiShell } from "@/components/wiki/wiki-shell"
import { useWikiActions } from "@/components/wiki/use-wiki-actions"
import type { BreadcrumbSegment } from "@/components/site-header"
import { Avatar, AvatarFallback, AvatarGroup, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useSession } from "@/lib/auth-client"
import { APP_TITLE } from "@/lib/route-meta"
import { setTabBaseTitle } from "@/lib/tab-indicator"
import { cn, getAvatarColor } from "@/lib/utils"
import {
  WikiApiError,
  WikiConflictError,
  createWikiPage,
  leaveWikiPresence,
  recordUrl,
  restoreWikiPage,
  sendWikiPresence,
  trackPendingWikiSave,
  updateWikiPage,
  wikiKeys,
  wikiNavigationQueryOptions,
  wikiPageQueryOptions,
  wikiPageTitle,
  type WikiNavigation,
  type WikiPage,
  type WikiPageDetail,
  type WikiPresenceUser,
  type WikiRecordType,
  type WikiTemplate,
  type WikiUserDirectory,
} from "@/lib/wiki"

type SaveStatus = "saved" | "unsaved" | "saving" | "error" | "failed" | "conflict"

const SAVE_DELAY_MS = 1200
const RETRY_DELAY_MS = 5000
const PRESENCE_INTERVAL_MS = 15_000
/** Browsers cap keepalive request bodies at 64KB. */
const KEEPALIVE_MAX_BYTES = 60_000

function isEmptyHtml(html: string) {
  return !html || /^(<p>\s*<\/p>)*$/.test(html.trim())
}

function relativeTime(value: string | null | undefined) {
  if (!value) return ""
  try {
    return formatDistanceToNow(new Date(value), { addSuffix: true })
  } catch {
    return ""
  }
}

// ---------------------------------------------------------------------------
// Header actions (rendered inside the shell, so they can open shell dialogs)
// ---------------------------------------------------------------------------

function SaveIndicator({ status }: { status: SaveStatus }) {
  if (status === "saving" || status === "unsaved") {
    return (
      <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
        <Spinner className="size-3" />
        Saving...
      </span>
    )
  }
  if (status === "error" || status === "failed") {
    return (
      <span className="hidden items-center gap-1.5 text-xs text-destructive sm:inline-flex">
        <CloudOffIcon className="size-3.5" />
        {status === "error" ? "Not Saved, Retrying" : "Not Saved"}
      </span>
    )
  }
  if (status === "conflict") {
    return (
      <span className="hidden items-center gap-1.5 text-xs text-amber-600 sm:inline-flex dark:text-amber-400">
        <AlertTriangleIcon className="size-3.5" />
        Conflict
      </span>
    )
  }
  return (
    <span className="hidden items-center gap-1 text-xs text-muted-foreground sm:inline-flex">
      <CheckIcon className="size-3.5" />
      Saved
    </span>
  )
}

function PresenceAvatars({ others }: { others: WikiPresenceUser[] }) {
  if (others.length === 0) return null
  return (
    <AvatarGroup className="hidden sm:flex">
      {others.slice(0, 4).map((user) => {
        const color = getAvatarColor(user.name)
        return (
          <Tooltip key={user.userId}>
            <TooltipTrigger asChild>
              <Avatar size="sm" className={cn(user.editing && "ring-2 ring-emerald-500")}>
                {user.image && <AvatarImage src={user.image} alt={user.name} />}
                <AvatarFallback className={cn(color.bg, color.text)}>{user.name.charAt(0).toUpperCase()}</AvatarFallback>
              </Avatar>
            </TooltipTrigger>
            <TooltipContent>
              {user.name} is {user.editing ? "editing" : "viewing"}
            </TooltipContent>
          </Tooltip>
        )
      })}
    </AvatarGroup>
  )
}

function PageHeaderActions({
  pageId,
  title,
  canEdit,
  isTrashed,
  isFavorite,
  status,
  others,
  onOpenHistory,
  onTrash,
}: {
  pageId: string
  title: string
  canEdit: boolean
  isTrashed: boolean
  isFavorite: boolean
  status: SaveStatus
  others: WikiPresenceUser[]
  onOpenHistory: () => void
  onTrash: () => void
}) {
  const shell = useWikiShell()
  const actions = useWikiActions()

  return (
    <>
      <PresenceAvatars others={others} />
      {canEdit && !isTrashed && <SaveIndicator status={status} />}
      {!canEdit && (
        <span className="hidden items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground sm:inline-flex">
          <EyeIcon className="size-3" />
          View Only
        </span>
      )}
      {!isTrashed && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={isFavorite ? "Remove from favorites" : "Add to favorites"}
              onClick={() => void actions.toggleFavorite(pageId, !isFavorite)}
            >
              <StarIcon className={cn(isFavorite && "fill-amber-400 text-amber-400")} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{isFavorite ? "Remove from favorites" : "Add to favorites"}</TooltipContent>
        </Tooltip>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Page actions">
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem
            onSelect={() => {
              void navigator.clipboard?.writeText(window.location.href)
              toast.success("Link copied")
            }}
          >
            <LinkIcon />
            Copy Link
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onOpenHistory}>
            <HistoryIcon />
            Page History
          </DropdownMenuItem>
          {canEdit && !isTrashed && (
            <>
              <DropdownMenuItem onSelect={() => void actions.duplicatePage(pageId)}>
                <CopyIcon />
                Duplicate
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => shell.openMoveDialog(pageId)}>
                <FolderInputIcon />
                Move To...
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => shell.openSaveTemplate({ id: pageId, title })}>
                <LayoutTemplateIcon />
                Save as Template
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={onTrash}
              >
                <Trash2Icon />
                Move to Trash
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

// ---------------------------------------------------------------------------
// Page screen
// ---------------------------------------------------------------------------

function PageSkeleton() {
  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-12 md:px-12">
      <Skeleton className="mb-4 size-12 rounded-lg" />
      <Skeleton className="mb-6 h-10 w-2/3" />
      <div className="space-y-3">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-4/6" />
      </div>
    </div>
  )
}

export function WikiPageScreen({ pageId }: { pageId: string }) {
  const detailQuery = useQuery(wikiPageQueryOptions(pageId))
  const navigationQuery = useQuery(wikiNavigationQueryOptions)
  const navigation = navigationQuery.data
  const detail = detailQuery.data

  const space = useMemo(() => {
    if (!detail) return null
    return navigation?.spaces.find((entry) => entry.id === detail.page.spaceId) ?? detail.space
  }, [detail, navigation?.spaces])

  const breadcrumbs = useMemo<BreadcrumbSegment[]>(() => {
    const crumbs: BreadcrumbSegment[] = [{ label: "Wiki", href: "/wiki" }]
    if (!detail) return crumbs
    if (space) crumbs.push({ label: `${space.icon ? `${space.icon} ` : ""}${space.name}` })
    for (const ancestor of detail.ancestors) {
      const live = navigation?.pages.find((page) => page.id === ancestor.id)
      crumbs.push({ label: wikiPageTitle(live ?? ancestor), href: `/wiki/${ancestor.id}` })
    }
    const livePage = navigation?.pages.find((page) => page.id === pageId)
    crumbs.push({ label: wikiPageTitle(livePage ?? detail.page) })
    return crumbs
  }, [detail, navigation?.pages, pageId, space])

  // The detail query is dropped whenever a page closes, so data here is always
  // from this visit. A failed background refetch keeps the editor mounted.
  if (detail && space) {
    return (
      <LoadedWikiPage
        pageId={pageId}
        detail={detail}
        navigation={navigation}
        breadcrumbs={breadcrumbs}
        canEdit={space.role !== "viewer"}
      />
    )
  }

  if (detailQuery.isError) {
    return (
      <WikiShell activePageId={pageId}>
        <div className="flex flex-col items-center gap-2 px-6 py-24 text-center">
          <FileTextIcon className="size-10 text-muted-foreground/40" />
          <p className="text-lg font-medium">Page Not Found</p>
          <p className="max-w-sm text-sm text-muted-foreground">
            It may have been deleted, or you don&apos;t have access to the space it&apos;s in.
          </p>
        </div>
      </WikiShell>
    )
  }

  return (
    <WikiShell activePageId={pageId}>
      <PageSkeleton />
    </WikiShell>
  )
}

function LoadedWikiPage({
  pageId,
  detail,
  navigation,
  breadcrumbs,
  canEdit: canEditSpace,
}: {
  pageId: string
  detail: WikiPageDetail
  navigation: WikiNavigation | undefined
  breadcrumbs: BreadcrumbSegment[]
  canEdit: boolean
}) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const actions = useWikiActions()
  const { data: session } = useSession()
  const currentUserId = session?.user?.id ?? ""

  const [isTrashed, setIsTrashed] = useState(detail.page.status === "trashed")
  const canEdit = canEditSpace && !isTrashed

  // --- Content state -------------------------------------------------------
  const editorRef = useRef<WikiEditorHandle | null>(null)
  const titleInputRef = useRef<HTMLTextAreaElement | null>(null)
  const [title, setTitle] = useState(detail.page.title)
  const [icon, setIcon] = useState<string | null>(detail.page.icon)
  const [editorEmpty, setEditorEmpty] = useState(isEmptyHtml(detail.page.contentHtml))
  const [status, setStatus] = useState<SaveStatus>("saved")
  const [conflict, setConflict] = useState<{ latest: WikiPage | null; users: WikiUserDirectory } | null>(null)
  const [remoteUpdate, setRemoteUpdate] = useState(false)
  const [others, setOthers] = useState<WikiPresenceUser[]>([])
  const [historyOpen, setHistoryOpen] = useState(false)
  const [lastEdit, setLastEdit] = useState({
    at: detail.page.lastEditedAt,
    by: detail.page.updatedByUserId,
  })

  // Save bookkeeping lives in refs: timers and async saves read the latest values.
  const revisionRef = useRef(detail.page.revision)
  const titleRef = useRef(detail.page.title)
  const iconRef = useRef<string | null>(detail.page.icon)
  const savedTitleRef = useRef(detail.page.title)
  const savedIconRef = useRef<string | null>(detail.page.icon)
  const editVersionRef = useRef(0)
  const savedEditVersionRef = useRef(0)
  const savingRef = useRef(false)
  const saveQueuedRef = useRef(false)
  const conflictRef = useRef(false)
  const focusedRef = useRef(false)
  const timerRef = useRef<number | null>(null)
  // Retries, queued saves and unload handlers reach the latest values through refs.
  const saveNowRef = useRef<(options?: { force?: boolean; keepalive?: boolean }) => Promise<void>>(async () => {})
  const canEditRef = useRef(canEdit)
  const inflightRef = useRef<Promise<void> | null>(null)
  const unmountedRef = useRef(false)
  const failedRef = useRef(false)
  // The editor's handle is detached before our passive cleanups run, so the
  // final HTML is captured in a layout cleanup (parents' run before children's).
  const lastHtmlRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    const editorHandle = editorRef
    return () => {
      lastHtmlRef.current = editorHandle.current?.getHtml() ?? lastHtmlRef.current
    }
  }, [])

  const isDirty = useCallback(
    () =>
      editVersionRef.current !== savedEditVersionRef.current ||
      titleRef.current !== savedTitleRef.current ||
      iconRef.current !== savedIconRef.current,
    []
  )

  const buildPayload = useCallback(
    (options: { force?: boolean } = {}) => {
      const payload: Parameters<typeof updateWikiPage>[1] = {}
      if (editVersionRef.current !== savedEditVersionRef.current || options.force) {
        const html = editorRef.current?.getHtml() ?? lastHtmlRef.current
        if (html !== null) {
          payload.contentHtml = html
          payload.baseRevision = revisionRef.current
        }
      }
      if (titleRef.current !== savedTitleRef.current) payload.title = titleRef.current
      if (iconRef.current !== savedIconRef.current) payload.icon = iconRef.current
      if (options.force) payload.force = true
      return payload
    },
    []
  )

  /** Mirrors a successful save into the sidebar and page caches. */
  const syncCaches = useCallback(
    (page: WikiPage) => {
      queryClient.setQueryData<WikiNavigation>(wikiKeys.navigation, (current) =>
        current
          ? {
              ...current,
              pages: current.pages.map((entry) =>
                entry.id === page.id
                  ? { ...entry, title: page.title, icon: page.icon, lastEditedAt: page.lastEditedAt }
                  : entry
              ),
            }
          : current
      )
      queryClient.setQueryData<WikiPageDetail>(wikiKeys.page(page.id), (current) =>
        current ? { ...current, page: { ...current.page, ...page } } : current
      )
    },
    [queryClient]
  )

  const applyServerPage = useCallback(
    (page: WikiPage, options: { replaceContent: boolean }) => {
      if (options.replaceContent) {
        editorRef.current?.setContent(page.contentHtml)
        setEditorEmpty(isEmptyHtml(page.contentHtml))
        savedEditVersionRef.current = editVersionRef.current
      }
      revisionRef.current = page.revision
      titleRef.current = page.title
      savedTitleRef.current = page.title
      iconRef.current = page.icon
      savedIconRef.current = page.icon
      setTitle(page.title)
      setIcon(page.icon)
      setLastEdit({ at: page.lastEditedAt, by: page.updatedByUserId })
      syncCaches(page)
    },
    [syncCaches]
  )

  const saveNow = useCallback(
    async (options: { force?: boolean; keepalive?: boolean } = {}) => {
      if (timerRef.current) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      if (!canEdit || unmountedRef.current) return
      if (conflictRef.current && !options.force) return
      if (savingRef.current) {
        saveQueuedRef.current = true
        return
      }
      const payload = buildPayload(options)
      if (Object.keys(payload).length === 0) {
        setStatus("saved")
        return
      }

      const sentEditVersion = editVersionRef.current
      const sentTitle = payload.title
      const sentIcon = payload.icon
      const keepalive = Boolean(options.keepalive) && new Blob([JSON.stringify(payload)]).size < KEEPALIVE_MAX_BYTES
      savingRef.current = true
      setStatus("saving")
      const request = (async () => {
        try {
          const { page } = await updateWikiPage(pageId, payload, { keepalive })
          // A reload/restore may have landed meanwhile with a newer revision.
          revisionRef.current = Math.max(revisionRef.current, page.revision)
          failedRef.current = false
          if (payload.contentHtml !== undefined) savedEditVersionRef.current = sentEditVersion
          if (sentTitle !== undefined) savedTitleRef.current = sentTitle
          if (sentIcon !== undefined) savedIconRef.current = sentIcon
          conflictRef.current = false
          setConflict(null)
          setRemoteUpdate(false)
          setLastEdit({ at: page.lastEditedAt, by: page.updatedByUserId })
          // Keep locally typed title/icon (they may be newer than the response).
          syncCaches({ ...page, title: titleRef.current, icon: iconRef.current })
          if (payload.contentHtml !== undefined) {
            void queryClient.invalidateQueries({ queryKey: wikiKeys.backlinks(pageId) })
          }
          setStatus(isDirty() ? "unsaved" : "saved")
        } catch (err) {
          if (err instanceof WikiConflictError) {
            conflictRef.current = true
            setConflict({ latest: err.latest, users: err.users })
            setStatus("conflict")
          } else if (
            err instanceof WikiApiError &&
            err.status >= 400 &&
            err.status < 500 &&
            err.status !== 408 &&
            err.status !== 429
          ) {
            // Retrying won't help (page trashed/deleted, access removed, too large).
            setStatus("failed")
            if (!failedRef.current) toast.error(`Changes not saved: ${err.message}`)
            failedRef.current = true
          } else {
            setStatus("error")
            if (!unmountedRef.current) {
              timerRef.current = window.setTimeout(() => void saveNowRef.current(), RETRY_DELAY_MS)
            }
          }
        } finally {
          savingRef.current = false
          if (saveQueuedRef.current) {
            saveQueuedRef.current = false
            if (!conflictRef.current && !unmountedRef.current) {
              timerRef.current = window.setTimeout(() => void saveNowRef.current(), 300)
            }
          }
        }
      })()
      inflightRef.current = request
      await request
      if (inflightRef.current === request) inflightRef.current = null
    },
    [buildPayload, canEdit, isDirty, pageId, queryClient, syncCaches]
  )

  useEffect(() => {
    saveNowRef.current = saveNow
    canEditRef.current = canEdit
  }, [saveNow, canEdit])

  const scheduleSave = useCallback(() => {
    setStatus((current) => (current === "conflict" ? current : "unsaved"))
    if (conflictRef.current) return
    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => void saveNow(), SAVE_DELAY_MS)
  }, [saveNow])

  const handleContentChange = useCallback(() => {
    editVersionRef.current += 1
    setEditorEmpty(editorRef.current?.isEmpty() ?? false)
    scheduleSave()
  }, [scheduleSave])

  const handleTitleChange = (value: string) => {
    const next = value.replace(/\n/g, " ")
    setTitle(next)
    titleRef.current = next
    scheduleSave()
  }

  const handleIconChange = (value: string | null) => {
    setIcon(value)
    iconRef.current = value
    scheduleSave()
  }

  // Closing the tab: save right away (keepalive survives the unload) and let
  // the browser warn that changes may be lost.
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      const uploading = editorRef.current?.isUploading() ?? false
      if (!canEditRef.current || (!isDirty() && !uploading)) return
      if (isDirty()) void saveNowRef.current({ keepalive: true })
      event.preventDefault()
    }
    window.addEventListener("beforeunload", beforeUnload)
    return () => window.removeEventListener("beforeunload", beforeUnload)
  }, [isDirty])

  // Leaving the page in-app: send whatever is unsaved, after any in-flight save
  // so it builds on the newest revision instead of conflicting with ourselves.
  useEffect(() => {
    unmountedRef.current = false // StrictMode remounts reuse the same refs.
    return () => {
      unmountedRef.current = true
      if (timerRef.current) window.clearTimeout(timerRef.current)
      const send = () => {
        if (!canEditRef.current || conflictRef.current || !isDirty()) return
        const payload = buildPayload()
        const keepalive = new Blob([JSON.stringify(payload)]).size < KEEPALIVE_MAX_BYTES
        const save = updateWikiPage(pageId, payload, { keepalive }).then(({ page }) => syncCaches(page))
        // Reopening this page waits for the save, so it loads the new revision.
        trackPendingWikiSave(pageId, save)
        save.catch(() => {
          toast.error(`Your last edits to "${titleRef.current.trim() || "Untitled"}" weren't saved`)
        })
      }
      const inflight = inflightRef.current
      if (inflight) trackPendingWikiSave(pageId, inflight.finally(send))
      else send()
    }
  }, [buildPayload, isDirty, pageId, queryClient, syncCaches])

  // --- Presence & remote changes ------------------------------------------
  const reloadLatest = useCallback(async (options: { auto?: boolean } = {}) => {
    const startedAtVersion = editVersionRef.current
    const fresh = await queryClient.fetchQuery({ ...wikiPageQueryOptions(pageId), staleTime: 0 })
    if (
      options.auto &&
      (editVersionRef.current !== startedAtVersion || isDirty() || focusedRef.current || savingRef.current)
    ) {
      // The user started editing while we fetched: offer the update instead.
      if (fresh.page.revision > revisionRef.current) setRemoteUpdate(true)
      return
    }
    applyServerPage(fresh.page, { replaceContent: true })
    conflictRef.current = false
    setConflict(null)
    setRemoteUpdate(false)
    setStatus("saved")
  }, [applyServerPage, isDirty, pageId, queryClient])

  useEffect(() => {
    if (isTrashed) return
    let cancelled = false
    const beat = async () => {
      try {
        const result = await sendWikiPresence(pageId, focusedRef.current || isDirty())
        if (cancelled) return
        setOthers(result.others)
        if (result.revision > revisionRef.current && !savingRef.current && !conflictRef.current) {
          // Someone else saved. Pull it in quietly if we have nothing to lose
          // and aren't mid-thought; otherwise offer it.
          if (!isDirty() && !focusedRef.current) await reloadLatest({ auto: true })
          else setRemoteUpdate(true)
        }
      } catch {
        // Presence is best-effort.
      }
    }
    void beat()
    const interval = window.setInterval(() => void beat(), PRESENCE_INTERVAL_MS)
    return () => {
      cancelled = true
      window.clearInterval(interval)
      void leaveWikiPresence(pageId).catch(() => {})
    }
  }, [isDirty, isTrashed, pageId, reloadLatest])

  // --- Misc ------------------------------------------------------------------
  useEffect(() => {
    setTabBaseTitle(`${title.trim() || "Untitled"} - Wiki - ${APP_TITLE}`)
  }, [title])

  useLayoutEffect(() => {
    const element = titleInputRef.current
    if (!element) return
    element.style.height = "auto"
    element.style.height = `${element.scrollHeight}px`
  }, [title])

  // New, untitled pages start with the cursor in the title.
  useEffect(() => {
    if (canEdit && !detail.page.title && isEmptyHtml(detail.page.contentHtml)) {
      titleInputRef.current?.focus()
    }
    // Only on first load of this page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const children = useMemo(
    () =>
      (navigation?.pages ?? [])
        .filter((page) => page.parentId === pageId)
        .sort((a, b) => a.order - b.order),
    [navigation?.pages, pageId]
  )
  const isFavorite = navigation?.favoritePageIds.includes(pageId) ?? detail.isFavorite

  const openPage = useCallback(
    (targetId: string) => void navigate({ to: "/wiki/$pageId", params: { pageId: targetId } }),
    [navigate]
  )
  const openRecord = useCallback(
    (type: WikiRecordType, id: string, label: string) => void navigate({ href: recordUrl(type, id, label) }),
    [navigate]
  )

  const createSubpage = useCallback(
    async (subTitle: string) => {
      const { page } = await createWikiPage({
        spaceId: detail.page.spaceId,
        parentId: pageId,
        title: subTitle,
      })
      void queryClient.invalidateQueries({ queryKey: wikiKeys.navigation })
      return { id: page.id, title: page.title, icon: page.icon }
    },
    [detail.page.spaceId, pageId, queryClient]
  )

  const applyTemplate = (template: WikiTemplate) => {
    editorRef.current?.setContent(template.contentHtml)
    if (!iconRef.current && template.icon) handleIconChange(template.icon)
    if (!titleRef.current.trim()) handleTitleChange(template.name)
    handleContentChange()
    editorRef.current?.focus("start")
  }

  const handleTrash = async () => {
    // Save pending edits first: once trashed, the page rejects saves.
    if (inflightRef.current) await inflightRef.current
    await saveNowRef.current()
    await actions.trashPage(pageId, { currentPageId: pageId })
  }

  const handleRestoreFromTrash = async () => {
    try {
      await restoreWikiPage(pageId)
      setIsTrashed(false)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: wikiKeys.navigation }),
        queryClient.invalidateQueries({ queryKey: wikiKeys.trash }),
      ])
      toast.success("Page restored")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to restore the page")
    }
  }

  const editorName = (userId: string) =>
    userId === currentUserId ? "you" : (detail.users[userId]?.name ?? "a teammate")
  const conflictAuthor = conflict?.latest ? (conflict.users[conflict.latest.updatedByUserId]?.name ?? "Someone") : "Someone"
  const othersEditing = others.filter((user) => user.editing)

  return (
    <WikiShell
      activePageId={pageId}
      breadcrumbs={breadcrumbs}
      headerActions={
        <PageHeaderActions
          pageId={pageId}
          title={title}
          canEdit={canEditSpace}
          isTrashed={isTrashed}
          isFavorite={isFavorite}
          status={status}
          others={others}
          onOpenHistory={() => setHistoryOpen(true)}
          onTrash={() => void handleTrash()}
        />
      }
    >
      <div className="mx-auto w-full max-w-3xl px-6 pb-32 pt-10 md:px-12">
        {isTrashed && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm">
            <span className="flex items-center gap-2 text-destructive">
              <Trash2Icon className="size-4" />
              This page is in the trash.
            </span>
            {canEditSpace && (
              <Button type="button" size="sm" variant="outline" onClick={() => void handleRestoreFromTrash()}>
                <RotateCcwIcon />
                Restore Page
              </Button>
            )}
          </div>
        )}

        {conflict && (
          <div className="mb-6 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
            <p className="flex items-center gap-2 font-medium text-amber-700 dark:text-amber-300">
              <AlertTriangleIcon className="size-4" />
              {conflictAuthor} saved changes while you were editing.
            </p>
            <p className="mt-1 text-muted-foreground">
              Your latest edits aren&apos;t saved. Keep yours to overwrite their changes, or load theirs and lose
              your unsaved edits. Either way, both versions stay in Page History.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={() => void saveNow({ force: true })}>
                Keep My Version
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => void reloadLatest()}>
                Load Their Version
              </Button>
            </div>
          </div>
        )}

        {!conflict && remoteUpdate && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/40 px-4 py-2.5 text-sm">
            <span className="text-muted-foreground">A newer version of this page was saved by someone else.</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                if (isDirty() && !window.confirm("Load the latest version? Your unsaved edits will be lost.")) return
                void reloadLatest()
              }}
            >
              Load Latest
            </Button>
          </div>
        )}

        {!conflict && !remoteUpdate && canEdit && othersEditing.length > 0 && (
          <div className="mb-6 rounded-lg border bg-muted/40 px-4 py-2.5 text-sm text-muted-foreground">
            {othersEditing.map((user) => user.name).join(", ")} {othersEditing.length === 1 ? "is" : "are"} also
            editing this page. If you both change it, whoever saves second will be asked which version to keep.
          </div>
        )}

        <div className="group/title">
          {icon ? (
            <WikiIconPicker
              onSelect={handleIconChange}
              onRemove={() => handleIconChange(null)}
              disabled={!canEdit}
            >
              <button
                type="button"
                className={cn("mb-2 rounded-lg p-1 text-5xl leading-none", canEdit && "hover:bg-muted")}
                aria-label="Change icon"
              >
                {icon}
              </button>
            </WikiIconPicker>
          ) : (
            canEdit && (
              <WikiIconPicker onSelect={handleIconChange}>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="mb-1 text-muted-foreground opacity-0 transition-opacity group-hover/title:opacity-100 focus-visible:opacity-100"
                >
                  <SmilePlusIcon />
                  Add Icon
                </Button>
              </WikiIconPicker>
            )
          )}

          <textarea
            ref={titleInputRef}
            value={title}
            rows={1}
            readOnly={!canEdit}
            maxLength={200}
            placeholder="Untitled"
            aria-label="Page title"
            onChange={(event) => handleTitleChange(event.target.value)}
            onFocus={() => (focusedRef.current = true)}
            onBlur={() => (focusedRef.current = false)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || (event.key === "ArrowDown" && !event.shiftKey)) {
                event.preventDefault()
                editorRef.current?.focus("start")
              }
              if (event.key === "s" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                void saveNow()
              }
            }}
            className="w-full resize-none overflow-hidden bg-transparent text-3xl font-bold leading-tight tracking-tight outline-none placeholder:text-muted-foreground/40 md:text-4xl"
          />
        </div>

        <p className="mb-8 mt-2 text-xs text-muted-foreground">
          Edited {relativeTime(lastEdit.at)} by {editorName(lastEdit.by)}
        </p>

        <WikiEditor
          editorRef={editorRef}
          pageId={pageId}
          initialHtml={detail.page.contentHtml}
          editable={canEdit}
          onChange={handleContentChange}
          onFocusChange={(focused) => (focusedRef.current = focused)}
          onSaveShortcut={() => void saveNow()}
          createSubpage={canEdit ? createSubpage : undefined}
          onExitTop={() => {
            const element = titleInputRef.current
            if (!element || !canEdit) return
            element.focus()
            element.setSelectionRange(element.value.length, element.value.length)
          }}
          linkedPages={detail.linkedPages}
          openPage={openPage}
          openRecord={openRecord}
          className="min-h-[40vh]"
        />

        {canEdit && editorEmpty && <WikiTemplateStarter onApply={applyTemplate} />}

        <WikiChildPages
          pages={children}
          canEdit={canEdit}
          onAdd={() => {
            void actions.createPage({ spaceId: detail.page.spaceId, parentId: pageId }).catch(() => {})
          }}
        />
        <WikiBacklinks pageId={pageId} />
      </div>

      <WikiHistorySheet
        pageId={pageId}
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        canRestore={canEdit}
        onRestored={(page) => {
          applyServerPage(page, { replaceContent: true })
          conflictRef.current = false
          setConflict(null)
          setStatus("saved")
        }}
      />
    </WikiShell>
  )
}
