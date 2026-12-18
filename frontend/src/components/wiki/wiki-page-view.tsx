import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { formatDistanceToNow } from "date-fns"
import {
  AlertTriangleIcon,
  CheckIcon,
  CloudOffIcon,
  CopyIcon,
  DownloadIcon,
  FileUpIcon,
  EyeIcon,
  FileTextIcon,
  FolderInputIcon,
  HistoryIcon,
  LayoutTemplateIcon,
  LinkIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  RotateCcwIcon,
  SmilePlusIcon,
  StarIcon,
  Trash2Icon,
} from "lucide-react"
import { toast } from "sonner"

import type { HocuspocusProvider } from "@hocuspocus/provider"

import {
  useWikiCollab,
  wikiCaretColor,
  type WikiCollabPeer,
  type WikiSavedEvent,
} from "@/components/wiki/use-wiki-collab"
import { WikiCommentsPanel, type WikiCommentDraft } from "@/components/wiki/wiki-comments-panel"
import { WikiEditor, type WikiEditorHandle } from "@/components/wiki/wiki-editor"
import type { WikiImportTarget } from "@/components/wiki/wiki-import-dialog"
import { WikiShareDialog } from "@/components/wiki/wiki-share-dialog"
import { WikiHistorySheet } from "@/components/wiki/wiki-history-sheet"
import { WikiIconPicker } from "@/components/wiki/wiki-icon-picker"
import { WikiBacklinks, WikiChildPages, WikiTemplateStarter } from "@/components/wiki/wiki-page-sections"
import { WikiShell, useWikiShell } from "@/components/wiki/wiki-shell"
import { WikiVerificationBadge } from "@/components/wiki/wiki-verification-badge"
import { useWikiActions } from "@/components/wiki/use-wiki-actions"
import type { BreadcrumbSegment } from "@/components/site-header"
import { Avatar, AvatarFallback, AvatarGroup, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useSession } from "@/lib/auth-client"
import { useEntitlements } from "@/lib/entitlements"
import { exportWikiPageMarkdown, printWikiPage } from "@/lib/wiki-export"
import { APP_TITLE } from "@/lib/route-meta"
import { setTabBaseTitle } from "@/lib/tab-indicator"
import { cn, getAvatarColor } from "@/lib/utils"
import {
  WikiApiError,
  allNavigationPages,
  createWikiPage,
  recordUrl,
  restoreWikiPage,
  trackPendingWikiSave,
  updateWikiPage,
  wikiKeys,
  wikiCommentsQueryOptions,
  wikiNavigationQueryOptions,
  wikiPageQueryOptions,
  wikiPageTitle,
  type WikiNavigation,
  type WikiPage,
  type WikiPageDetail,
  type WikiRecordType,
  type WikiTemplate,
} from "@/lib/wiki"

type SaveStatus = "saved" | "saving" | "offline" | "failed"

const META_SAVE_DELAY_MS = 800
const RETRY_DELAY_MS = 5000
/** How long trashing waits for edits still on their way to the server. */
const TRASH_SYNC_WAIT_MS = 3000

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

/** Resolves once the provider has sent everything (or after `timeoutMs`). */
function waitForSync(provider: HocuspocusProvider | null, timeoutMs: number) {
  if (!provider?.hasUnsyncedChanges) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const done = () => {
      window.clearTimeout(timer)
      provider.off("unsyncedChanges", check)
      resolve()
    }
    const check = ({ number }: { number: number }) => {
      if (number === 0) done()
    }
    const timer = window.setTimeout(done, timeoutMs)
    provider.on("unsyncedChanges", check)
  })
}

// ---------------------------------------------------------------------------
// Header actions (rendered inside the shell, so they can open shell dialogs)
// ---------------------------------------------------------------------------

function SaveIndicator({ status }: { status: SaveStatus }) {
  if (status === "saving") {
    return (
      <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
        <Spinner className="size-3" />
        Saving...
      </span>
    )
  }
  if (status === "offline") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="hidden items-center gap-1.5 text-xs text-amber-600 sm:inline-flex dark:text-amber-400">
            <CloudOffIcon className="size-3.5" />
            Offline
          </span>
        </TooltipTrigger>
        <TooltipContent>Your edits are kept and will sync when the connection is back</TooltipContent>
      </Tooltip>
    )
  }
  if (status === "failed") {
    return (
      <span className="hidden items-center gap-1.5 text-xs text-destructive sm:inline-flex">
        <CloudOffIcon className="size-3.5" />
        Not Saved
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

function PresenceAvatars({ others }: { others: WikiCollabPeer[] }) {
  if (others.length === 0) return null
  return (
    <AvatarGroup className="hidden sm:flex">
      {others.slice(0, 4).map((user) => {
        const color = getAvatarColor(user.name)
        return (
          <Tooltip key={user.userId}>
            <TooltipTrigger asChild>
              <Avatar size="sm" style={user.editing ? { boxShadow: `0 0 0 2px ${user.color}` } : undefined}>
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
      {others.length > 4 && (
        <Avatar size="sm">
          <AvatarFallback className="text-[10px]">+{others.length - 4}</AvatarFallback>
        </Avatar>
      )}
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
  commentCount,
  onOpenComments,
  onOpenShare,
  importTarget,
  onExport,
  onOpenHistory,
  onTrash,
}: {
  pageId: string
  title: string
  canEdit: boolean
  isTrashed: boolean
  isFavorite: boolean
  status: SaveStatus
  others: WikiCollabPeer[]
  commentCount: number
  onOpenComments: () => void
  onOpenShare: () => void
  importTarget: WikiImportTarget | null
  onExport: (format: "markdown" | "pdf") => void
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
        <Button type="button" variant="ghost" size="sm" className="px-2" onClick={onOpenShare}>
          Share
        </Button>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button type="button" variant="ghost" size="sm" className="gap-1 px-2" aria-label="Comments" onClick={onOpenComments}>
            <MessageSquareIcon />
            {commentCount > 0 && <span className="text-xs tabular-nums">{commentCount}</span>}
          </Button>
        </TooltipTrigger>
        <TooltipContent>Comments</TooltipContent>
      </Tooltip>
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
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <DownloadIcon />
              Export
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem onSelect={() => onExport("markdown")}>Markdown (.md)</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onExport("pdf")}>PDF</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {importTarget && (
            <DropdownMenuItem onSelect={() => shell.openImport(importTarget)}>
              <FileUpIcon />
              Import Sub-pages...
            </DropdownMenuItem>
          )}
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

export function WikiPageScreen({ pageId, commentId = null }: { pageId: string; commentId?: string | null }) {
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
    if (detail.access.viaShare) crumbs.push({ label: "Shared with Me" })
    else if (space) crumbs.push({ label: `${space.icon ? `${space.icon} ` : ""}${space.name}` })
    const pages = allNavigationPages(navigation)
    for (const ancestor of detail.ancestors) {
      const live = pages.find((page) => page.id === ancestor.id)
      crumbs.push({ label: wikiPageTitle(live ?? ancestor), href: `/wiki/${ancestor.id}` })
    }
    const livePage = pages.find((page) => page.id === pageId)
    crumbs.push({ label: wikiPageTitle(livePage ?? detail.page) })
    return crumbs
  }, [detail, navigation, pageId, space])

  // The detail query is dropped whenever a page closes, so data here is always
  // from this visit. A failed background refetch keeps the editor mounted.
  if (detail && space) {
    return (
      <LoadedWikiPage
        pageId={pageId}
        detail={detail}
        navigation={navigation}
        breadcrumbs={breadcrumbs}
        access={detail.access}
        initialCommentId={commentId}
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
  access,
  initialCommentId,
}: {
  pageId: string
  detail: WikiPageDetail
  navigation: WikiNavigation | undefined
  breadcrumbs: BreadcrumbSegment[]
  access: WikiPageDetail["access"]
  initialCommentId: string | null
}) {
  /** Can edit this page (through its space or a share). */
  const canEditSpace = access.role !== "viewer"
  /** Can move, trash, duplicate and share it (space editors only). */
  const canManage = access.spaceRole === "editor" || access.spaceRole === "admin"
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const actions = useWikiActions()
  const { data: session } = useSession()
  const { hasFeature, hasModuleAccess } = useEntitlements()
  const sessionUser = session?.user
  const currentUserId = sessionUser?.id ?? ""
  const collabUser = useMemo(
    () =>
      sessionUser
        ? { id: sessionUser.id, name: sessionUser.name || sessionUser.email, image: sessionUser.image ?? null }
        : null,
    [sessionUser]
  )

  const [isTrashed, setIsTrashed] = useState(detail.page.status === "trashed")

  // --- Title & icon (saved over REST; the body syncs live) ---------------------
  const editorRef = useRef<WikiEditorHandle | null>(null)
  const titleInputRef = useRef<HTMLTextAreaElement | null>(null)
  const [title, setTitle] = useState(detail.page.title)
  const [icon, setIcon] = useState<string | null>(detail.page.icon)
  const [editorEmpty, setEditorEmpty] = useState(isEmptyHtml(detail.page.contentHtml))
  /** Comment threads whose anchor is still in the document. */
  const [anchoredIds, setAnchoredIds] = useState<Set<string>>(() => new Set())
  const [metaStatus, setMetaStatus] = useState<"saved" | "saving" | "failed">("saved")
  const [historyOpen, setHistoryOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [lastEdit, setLastEdit] = useState({
    at: detail.page.lastEditedAt,
    by: detail.page.updatedByUserId,
  })
  const [verification, setVerification] = useState(detail.page.verification ?? null)
  const [verificationUsers, setVerificationUsers] = useState(detail.users)

  const titleRef = useRef(detail.page.title)
  const iconRef = useRef<string | null>(detail.page.icon)
  const savedTitleRef = useRef(detail.page.title)
  const savedIconRef = useRef<string | null>(detail.page.icon)
  const timerRef = useRef<number | null>(null)
  const savingRef = useRef(false)
  const queuedRef = useRef(false)
  const inflightRef = useRef<Promise<void> | null>(null)
  const unmountedRef = useRef(false)
  // Retries and timers reach the latest saveMeta through this ref.
  const saveMetaRef = useRef<() => Promise<void>>(async () => {})

  const isMetaDirty = useCallback(
    () => titleRef.current !== savedTitleRef.current || iconRef.current !== savedIconRef.current,
    []
  )

  /** Mirrors a save into the sidebar and page caches. */
  const syncCaches = useCallback(
    (page: Pick<WikiPage, "title" | "icon" | "lastEditedAt"> & Partial<Pick<WikiPage, "revision" | "updatedByUserId">>) => {
      const patch = <T extends { id: string }>(entry: T): T =>
        entry.id === pageId ? { ...entry, title: page.title, icon: page.icon, lastEditedAt: page.lastEditedAt } : entry
      queryClient.setQueryData<WikiNavigation>(wikiKeys.navigation, (current) =>
        current
          ? {
              ...current,
              pages: current.pages.map(patch),
              shared: { pages: current.shared.pages.map(patch) },
            }
          : current
      )
      queryClient.setQueryData<WikiPageDetail>(wikiKeys.page(pageId), (current) =>
        current ? { ...current, page: { ...current.page, ...page } } : current
      )
    },
    [pageId, queryClient]
  )

  const saveMeta = useCallback(async () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (unmountedRef.current) return
    if (savingRef.current) {
      queuedRef.current = true
      return
    }
    const payload: { title?: string; icon?: string | null } = {}
    if (titleRef.current !== savedTitleRef.current) payload.title = titleRef.current
    if (iconRef.current !== savedIconRef.current) payload.icon = iconRef.current
    if (Object.keys(payload).length === 0) {
      setMetaStatus("saved")
      return
    }

    savingRef.current = true
    setMetaStatus("saving")
    const request = (async () => {
      try {
        const { page } = await updateWikiPage(pageId, payload)
        if (payload.title !== undefined) savedTitleRef.current = payload.title
        if (payload.icon !== undefined) savedIconRef.current = payload.icon
        setLastEdit({ at: page.lastEditedAt, by: page.updatedByUserId })
        // Keep locally typed title/icon (they may be newer than the response).
        syncCaches({ ...page, title: titleRef.current, icon: iconRef.current })
        setMetaStatus(isMetaDirty() ? "saving" : "saved")
      } catch (err) {
        const permanent =
          err instanceof WikiApiError && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429
        setMetaStatus("failed")
        if (permanent) {
          toast.error(`Title not saved: ${err.message}`)
        } else if (!unmountedRef.current) {
          timerRef.current = window.setTimeout(() => void saveMetaRef.current(), RETRY_DELAY_MS)
        }
      } finally {
        savingRef.current = false
        if (queuedRef.current) {
          queuedRef.current = false
          if (!unmountedRef.current) timerRef.current = window.setTimeout(() => void saveMetaRef.current(), 300)
        }
      }
    })()
    inflightRef.current = request
    await request
    if (inflightRef.current === request) inflightRef.current = null
  }, [isMetaDirty, pageId, syncCaches])
  useEffect(() => {
    saveMetaRef.current = saveMeta
  }, [saveMeta])

  const scheduleMetaSave = useCallback(() => {
    setMetaStatus("saving")
    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => void saveMetaRef.current(), META_SAVE_DELAY_MS)
  }, [])

  // --- Live document ---------------------------------------------------------
  const handleSaved = useCallback(
    (event: WikiSavedEvent) => {
      setLastEdit({ at: event.lastEditedAt, by: event.updatedByUserId })
      // Take someone else's title/icon unless ours has changes on the way.
      if (titleRef.current === savedTitleRef.current) {
        titleRef.current = event.title
        savedTitleRef.current = event.title
        setTitle(event.title)
      }
      if (iconRef.current === savedIconRef.current) {
        iconRef.current = event.icon
        savedIconRef.current = event.icon
        setIcon(event.icon)
      }
      syncCaches({
        title: titleRef.current,
        icon: iconRef.current,
        lastEditedAt: event.lastEditedAt,
        revision: event.revision,
        updatedByUserId: event.updatedByUserId,
      })
    },
    [syncCaches]
  )

  const refreshComments = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: wikiKeys.comments(pageId) }),
    [pageId, queryClient]
  )
  const collab = useWikiCollab({ pageId, user: collabUser, onSaved: handleSaved, onCommentsChanged: refreshComments })
  const { provider } = collab
  const canEdit = canEditSpace && !isTrashed && !collab.readOnly

  const collabEditor = useMemo(
    () =>
      provider && collabUser
        ? { provider, user: { ...collabUser, color: wikiCaretColor(collabUser.id) } }
        : null,
    [collabUser, provider]
  )

  // Remote edits can empty or fill the page too (template starter).
  useEffect(() => {
    if (!provider || !collab.synced) return
    let frame = 0
    const onUpdate = (attempt = 0) => {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => {
        const handle = editorRef.current
        // The editor mounts right after the first sync; wait a few frames for it.
        if (!handle) {
          if (typeof attempt === "number" && attempt < 20) onUpdate(attempt + 1)
          return
        }
        setEditorEmpty(handle.isEmpty())
        const ids = handle.commentIds()
        setAnchoredIds((current) =>
          current.size === ids.length && ids.every((id) => current.has(id)) ? current : new Set(ids)
        )
      })
    }
    const onDocumentUpdate = () => onUpdate()
    onUpdate()
    provider.document.on("update", onDocumentUpdate)
    return () => {
      window.cancelAnimationFrame(frame)
      provider.document.off("update", onDocumentUpdate)
    }
  }, [provider, collab.synced])

  // --- Comments --------------------------------------------------------------
  const commentsQuery = useQuery(wikiCommentsQueryOptions(pageId))
  const [commentsOpen, setCommentsOpen] = useState(Boolean(initialCommentId))
  const [activeThreadId, setActiveThreadId] = useState<string | null>(initialCommentId)
  const [commentDraft, setCommentDraft] = useState<WikiCommentDraft | null>(null)
  const openThreadCount = (commentsQuery.data?.threads ?? []).filter((thread) => !thread.resolved).length

  // Highlight anchors of open discussions (and the draft); resolved ones read as plain text.
  const commentStyles = useMemo(() => {
    const open = (commentsQuery.data?.threads ?? []).filter((thread) => !thread.resolved).map((thread) => thread.id)
    if (commentDraft) open.push(commentDraft.threadId)
    const rules: string[] = []
    if (open.length > 0) {
      rules.push(
        `${open.map((id) => `.wiki-content [data-comment-id="${id}"]`).join(",")}{background-color:var(--wiki-comment-bg);border-bottom:2px solid var(--wiki-comment-border);cursor:pointer}`
      )
    }
    const active = commentDraft?.threadId ?? activeThreadId
    if (active && commentsOpen) {
      rules.push(`.wiki-content [data-comment-id="${active}"]{background-color:var(--wiki-comment-active-bg)}`)
    }
    return rules.join("\n")
  }, [activeThreadId, commentDraft, commentsOpen, commentsQuery.data])

  // Opened from a notification: bring the discussion into view once the page is there.
  const revealedInitialRef = useRef(false)
  useEffect(() => {
    if (!initialCommentId || !collab.synced || revealedInitialRef.current) return
    revealedInitialRef.current = true
    const frame = window.requestAnimationFrame(() => editorRef.current?.revealComment(initialCommentId))
    return () => window.cancelAnimationFrame(frame)
  }, [collab.synced, initialCommentId])

  const startComment = useCallback(
    (anchor: WikiCommentDraft) => {
      // One draft at a time: an abandoned one loses its anchor.
      setCommentDraft((current) => {
        if (current) editorRef.current?.removeComment(current.threadId)
        return anchor
      })
      setActiveThreadId(anchor.threadId)
      setCommentsOpen(true)
    },
    []
  )

  const activateThread = useCallback((threadId: string) => {
    setActiveThreadId(threadId || null)
    if (threadId) editorRef.current?.revealComment(threadId)
  }, [])

  const openThreadFromPage = useCallback(
    (threadId: string) => {
      const known = commentsQuery.data?.threads.some((thread) => thread.id === threadId && !thread.resolved)
      if (!known) return
      setActiveThreadId(threadId)
      setCommentsOpen(true)
    },
    [commentsQuery.data]
  )

  const handleCommentsOpenChange = (open: boolean) => {
    setCommentsOpen(open)
    if (!open && commentDraft) {
      editorRef.current?.removeComment(commentDraft.threadId)
      setCommentDraft(null)
    }
  }

  const unsyncedRef = useRef(false)
  const canEditRef = useRef(canEdit)
  useEffect(() => {
    unsyncedRef.current = collab.unsynced
    canEditRef.current = canEdit
  }, [canEdit, collab.unsynced])

  // Closing the tab with edits still on their way: let the browser warn.
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      const uploading = editorRef.current?.isUploading() ?? false
      if (!canEditRef.current) return
      if (!unsyncedRef.current && !isMetaDirty() && !uploading) return
      if (isMetaDirty()) void saveMetaRef.current()
      event.preventDefault()
    }
    window.addEventListener("beforeunload", beforeUnload)
    return () => window.removeEventListener("beforeunload", beforeUnload)
  }, [isMetaDirty])

  // Leaving the page in-app: send a pending title/icon change.
  useEffect(() => {
    unmountedRef.current = false // StrictMode remounts reuse the same refs.
    return () => {
      unmountedRef.current = true
      if (timerRef.current) window.clearTimeout(timerRef.current)
      const send = () => {
        if (!canEditRef.current || !isMetaDirty()) return
        const payload: { title?: string; icon?: string | null } = {}
        if (titleRef.current !== savedTitleRef.current) payload.title = titleRef.current
        if (iconRef.current !== savedIconRef.current) payload.icon = iconRef.current
        const save = updateWikiPage(pageId, payload, { keepalive: true }).then(({ page }) => syncCaches(page))
        // Reopening this page waits for the save, so it loads the new title.
        trackPendingWikiSave(pageId, save)
        save.catch(() => {
          toast.error(`The new title of "${titleRef.current.trim() || "Untitled"}" wasn't saved`)
        })
      }
      const inflight = inflightRef.current
      if (inflight) trackPendingWikiSave(pageId, inflight.finally(send))
      else send()
    }
  }, [isMetaDirty, pageId, syncCaches])

  const handleTitleChange = (value: string) => {
    const next = value.replace(/\n/g, " ")
    setTitle(next)
    titleRef.current = next
    scheduleMetaSave()
  }

  const handleIconChange = (value: string | null) => {
    setIcon(value)
    iconRef.current = value
    scheduleMetaSave()
  }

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

  // New, untitled pages start with the cursor in the title (once the body has loaded).
  const focusedOnLoadRef = useRef(false)
  useEffect(() => {
    if (!collab.synced || focusedOnLoadRef.current) return
    focusedOnLoadRef.current = true
    if (canEdit && !titleRef.current && (editorRef.current?.isEmpty() ?? true)) {
      titleInputRef.current?.focus()
    }
  }, [canEdit, collab.synced])

  const children = useMemo(
    () =>
      allNavigationPages(navigation)
        .filter((page) => page.parentId === pageId)
        .sort((a, b) => a.order - b.order),
    [navigation, pageId]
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
    setEditorEmpty(isEmptyHtml(template.contentHtml))
    if (!iconRef.current && template.icon) handleIconChange(template.icon)
    if (!titleRef.current.trim()) handleTitleChange(template.name)
    editorRef.current?.focus("start")
  }

  const handleExport = (format: "markdown" | "pdf") => {
    const pageTitle = titleRef.current
    if (format === "markdown") {
      const html = editorRef.current?.getHtml()
      if (html === null || html === undefined) return
      exportWikiPageMarkdown(pageTitle, html)
      return
    }
    const rendered = editorRef.current?.getRenderedHtml()
    if (!rendered) return
    if (!printWikiPage(pageTitle, iconRef.current, rendered)) {
      toast.error("Allow pop-ups for this site to export as PDF")
    }
  }

  const handleTrash = async () => {
    // Once trashed, the page takes no more edits: send what's pending first.
    if (inflightRef.current) await inflightRef.current
    await saveMetaRef.current()
    await waitForSync(provider, TRASH_SYNC_WAIT_MS)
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

  const editorName = (userId: string) => {
    if (userId === currentUserId) return "you"
    return (
      detail.users[userId]?.name ?? collab.peers.find((peer) => peer.userId === userId)?.name ?? "a teammate"
    )
  }

  const status: SaveStatus =
    metaStatus === "failed"
      ? "failed"
      : collab.synced && collab.connection !== "connected"
        ? "offline"
        : collab.unsynced || metaStatus === "saving"
          ? "saving"
          : "saved"

  return (
    <WikiShell
      activePageId={pageId}
      breadcrumbs={breadcrumbs}
      headerActions={
        <PageHeaderActions
          pageId={pageId}
          title={title}
          canEdit={canManage && !collab.readOnly}
          isTrashed={isTrashed}
          onOpenShare={() => setShareOpen(true)}
          importTarget={
            canEdit ? { spaceId: detail.page.spaceId, parentId: pageId, label: title.trim() || "Untitled" } : null
          }
          onExport={handleExport}
          isFavorite={isFavorite}
          status={status}
          others={collab.peers}
          commentCount={openThreadCount}
          onOpenComments={() => handleCommentsOpenChange(!commentsOpen)}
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
            {canManage && (
              <Button type="button" size="sm" variant="outline" onClick={() => void handleRestoreFromTrash()}>
                <RotateCcwIcon />
                Restore Page
              </Button>
            )}
          </div>
        )}

        {collab.connection === "denied" && (
          <div className="mb-6 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
            <p className="flex items-center gap-2 font-medium text-amber-700 dark:text-amber-300">
              <AlertTriangleIcon className="size-4" />
              This page can&apos;t be opened right now.
            </p>
            <p className="mt-1 text-muted-foreground">
              It may have been deleted, or your access to it changed. Reload to try again.
            </p>
            <Button type="button" size="sm" variant="outline" className="mt-3" onClick={() => window.location.reload()}>
              Reload
            </Button>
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
            onKeyDown={(event) => {
              if (event.key === "Enter" || (event.key === "ArrowDown" && !event.shiftKey)) {
                event.preventDefault()
                editorRef.current?.focus("start")
              }
              if (event.key === "s" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                void saveMeta()
              }
            }}
            className="w-full resize-none overflow-hidden bg-transparent text-3xl font-bold leading-tight tracking-tight outline-none placeholder:text-muted-foreground/40 md:text-4xl"
          />
        </div>

        <div className="mb-8 mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>
            Edited {relativeTime(lastEdit.at)} by {editorName(lastEdit.by)}
          </span>
          {!isTrashed && (
            <WikiVerificationBadge
              pageId={pageId}
              verification={verification}
              users={verificationUsers}
              currentUserId={currentUserId}
              canManage={canManage}
              canEdit={canEditSpace}
              onChange={(result) => {
                setVerification(result.verification)
                setVerificationUsers((current) => ({ ...current, ...result.users }))
                queryClient.setQueryData<WikiPageDetail>(wikiKeys.page(pageId), (current) =>
                  current
                    ? {
                        ...current,
                        page: { ...current.page, verification: result.verification },
                        users: { ...current.users, ...result.users },
                      }
                    : current
                )
              }}
            />
          )}
        </div>

        {collabEditor && collab.synced ? (
          <WikiEditor
            editorRef={editorRef}
            pageId={pageId}
            collab={collabEditor}
            editable={canEdit}
            onChange={() => setEditorEmpty(editorRef.current?.isEmpty() ?? false)}
            onSaveShortcut={() => void saveMeta()}
            createSubpage={canEdit ? createSubpage : undefined}
            onStartComment={canEdit ? startComment : undefined}
            onCommentClick={openThreadFromPage}
            aiEnabled={canEdit && hasFeature("chat") && hasModuleAccess("chat")}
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
        ) : collab.connection === "denied" ? null : (
          <div className="min-h-[40vh] space-y-3" aria-busy="true" aria-label="Loading page">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-4 w-4/6" />
          </div>
        )}

        {canEdit && collab.synced && editorEmpty && <WikiTemplateStarter onApply={applyTemplate} />}

        <WikiChildPages
          pages={children}
          canEdit={canEdit}
          onAdd={() => {
            void actions.createPage({ spaceId: detail.page.spaceId, parentId: pageId }).catch(() => {})
          }}
        />
        <WikiBacklinks pageId={pageId} />
      </div>

      {commentStyles && <style>{commentStyles}</style>}
      <WikiCommentsPanel
        pageId={pageId}
        open={commentsOpen}
        onOpenChange={handleCommentsOpenChange}
        currentUserId={currentUserId}
        canEdit={canEdit}
        canReply={!isTrashed}
        isSpaceAdmin={access.spaceRole === "admin"}
        draft={commentDraft}
        onDraftSaved={(threadId) => {
          setCommentDraft(null)
          setActiveThreadId(threadId)
          setAnchoredIds((current) => new Set([...current, threadId]))
        }}
        onDraftCancelled={(threadId) => {
          editorRef.current?.removeComment(threadId)
          setCommentDraft(null)
          setActiveThreadId(null)
        }}
        activeThreadId={activeThreadId}
        onActivate={activateThread}
        anchoredIds={anchoredIds}
        onThreadDeleted={(threadId) => {
          editorRef.current?.removeComment(threadId)
          if (activeThreadId === threadId) setActiveThreadId(null)
        }}
      />

      <WikiShareDialog pageId={pageId} open={shareOpen} onOpenChange={setShareOpen} />

      <WikiHistorySheet
        pageId={pageId}
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        canRestore={canEdit}
        onRestored={(page) => {
          // The restored content arrives through the live document.
          setLastEdit({ at: page.lastEditedAt, by: page.updatedByUserId })
          if (!isMetaDirty()) {
            titleRef.current = savedTitleRef.current = page.title
            iconRef.current = savedIconRef.current = page.icon
            setTitle(page.title)
            setIcon(page.icon)
          }
          syncCaches(page)
        }}
      />
    </WikiShell>
  )
}
