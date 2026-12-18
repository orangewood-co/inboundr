import { useMemo, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { formatDistanceToNow } from "date-fns"
import { CheckCircle2Icon, MessageSquareIcon, MoreHorizontalIcon, RotateCcwIcon } from "lucide-react"
import { toast } from "sonner"

import { RichContent } from "@/components/editor/rich-content"
import { RichEditor, type RichEditorApi } from "@/components/editor/rich-editor"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { cn, getAvatarColor } from "@/lib/utils"
import {
  createWikiCommentThread,
  deleteWikiComment,
  deleteWikiCommentThread,
  replyToWikiComment,
  resolveWikiCommentThread,
  updateWikiComment,
  wikiCommentsQueryOptions,
  wikiKeys,
  type WikiComment,
  type WikiCommentInput,
  type WikiCommentThread,
  type WikiUserDirectory,
} from "@/lib/wiki"

export interface WikiCommentDraft {
  threadId: string
  quote: string
}

function relativeTime(value: string) {
  try {
    return formatDistanceToNow(new Date(value), { addSuffix: true })
  } catch {
    return ""
  }
}

function UserAvatar({ name, image }: { name: string; image: string | null }) {
  const color = getAvatarColor(name)
  return (
    <Avatar size="sm">
      {image && <AvatarImage src={image} alt={name} />}
      <AvatarFallback className={cn(color.bg, color.text)}>{name.charAt(0).toUpperCase()}</AvatarFallback>
    </Avatar>
  )
}

/** The rich composer used for new comments, replies and edits. */
function CommentComposer({
  placeholder,
  submitLabel,
  initialHtml,
  initialAttachments,
  autoFocus,
  onSubmit,
  onCancel,
}: {
  placeholder: string
  submitLabel: string
  initialHtml?: string
  initialAttachments?: WikiComment["attachments"]
  autoFocus?: boolean
  onSubmit: (input: WikiCommentInput) => Promise<void>
  onCancel?: () => void
}) {
  const apiRef = useRef<RichEditorApi | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    const api = apiRef.current
    if (!api || busy) return
    if (api.isUploading()) {
      toast.error("Wait for the upload to finish")
      return
    }
    const payload = api.getPayload()
    if (payload.isEmpty) return
    setBusy(true)
    try {
      await onSubmit({ bodyHtml: payload.bodyHtml, attachments: payload.attachments })
      api.reset()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save the comment")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      <RichEditor
        apiRef={apiRef}
        uploadScope="wiki"
        enableMentions
        placeholder={placeholder}
        initialHtml={initialHtml}
        initialAttachments={initialAttachments}
        autoFocus={autoFocus}
        disabled={busy}
        onSubmitShortcut={() => void submit()}
      />
      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="button" size="sm" disabled={busy} onClick={() => void submit()}>
          {busy && <Spinner />}
          {submitLabel}
        </Button>
      </div>
    </div>
  )
}

function ThreadCard({
  pageId,
  thread,
  users,
  anchored,
  active,
  currentUserId,
  canResolve,
  canReply,
  isSpaceAdmin,
  onActivate,
  onThreadDeleted,
}: {
  pageId: string
  thread: WikiCommentThread
  users: WikiUserDirectory
  anchored: boolean
  active: boolean
  currentUserId: string
  canResolve: boolean
  canReply: boolean
  isSpaceAdmin: boolean
  onActivate: () => void
  onThreadDeleted: (threadId: string) => void
}) {
  const queryClient = useQueryClient()
  const [replying, setReplying] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const name = (userId: string) => users[userId]?.name ?? "Former member"

  const refresh = () => queryClient.invalidateQueries({ queryKey: wikiKeys.comments(pageId) })

  const run = async (action: () => Promise<unknown>, failure: string) => {
    setBusy(true)
    try {
      await action()
      await refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : failure)
    } finally {
      setBusy(false)
    }
  }

  const deleteThread = () => {
    if (!window.confirm("Delete this discussion and all its replies?")) return
    void run(async () => {
      await deleteWikiCommentThread(pageId, thread.id)
      onThreadDeleted(thread.id)
    }, "Failed to delete the discussion")
  }

  const canDeleteThread = thread.createdByUserId === currentUserId || isSpaceAdmin

  return (
    <div
      className={cn(
        "rounded-lg border bg-background p-3 transition-shadow",
        active && "border-amber-400/70 shadow-sm ring-1 ring-amber-400/40"
      )}
      onClick={onActivate}
    >
      <div className="mb-2 flex items-start gap-2">
        <p className="line-clamp-2 flex-1 border-l-2 border-amber-400 pl-2 text-xs italic text-muted-foreground">
          {thread.quote || "Comment"}
        </p>
        {(canResolve || canDeleteThread) && (
          <div className="flex shrink-0 items-center" onClick={(event) => event.stopPropagation()}>
            {canResolve && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={thread.resolved ? "Reopen" : "Resolve"}
                title={thread.resolved ? "Reopen" : "Resolve"}
                disabled={busy}
                onClick={() =>
                  void run(
                    () => resolveWikiCommentThread(pageId, thread.id, !thread.resolved),
                    "Failed to update the discussion"
                  )
                }
              >
                {thread.resolved ? <RotateCcwIcon /> : <CheckCircle2Icon />}
              </Button>
            )}
            {canDeleteThread && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="icon-xs" aria-label="Discussion actions">
                    <MoreHorizontalIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem variant="destructive" onSelect={deleteThread}>
                    Delete Discussion
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
      </div>
      {!anchored && (
        <p className="mb-2 text-xs text-muted-foreground">The commented text was removed from the page.</p>
      )}

      <div className="space-y-3">
        {thread.comments.map((comment) => {
          const own = comment.authorUserId === currentUserId
          const author = users[comment.authorUserId]
          return (
            <div key={comment.id} className="group/comment">
              <div className="flex items-center gap-2">
                <UserAvatar name={name(comment.authorUserId)} image={author?.image ?? null} />
                <span className="truncate text-sm font-medium">{name(comment.authorUserId)}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {relativeTime(comment.createdAt)}
                  {comment.editedAt ? " (edited)" : ""}
                </span>
                {(own || isSpaceAdmin) && (
                  <div className="ml-auto" onClick={(event) => event.stopPropagation()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Comment actions"
                          className="opacity-0 group-hover/comment:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
                        >
                          <MoreHorizontalIcon />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {own && <DropdownMenuItem onSelect={() => setEditingId(comment.id)}>Edit</DropdownMenuItem>}
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={() => {
                            if (!window.confirm("Delete this comment?")) return
                            void run(async () => {
                              const result = await deleteWikiComment(pageId, thread.id, comment.id)
                              if (result.threadDeleted) onThreadDeleted(thread.id)
                            }, "Failed to delete the comment")
                          }}
                        >
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
              </div>
              <div className="mt-1 pl-8" onClick={(event) => editingId === comment.id && event.stopPropagation()}>
                {editingId === comment.id ? (
                  <CommentComposer
                    placeholder="Edit the comment..."
                    submitLabel="Save"
                    initialHtml={comment.bodyHtml}
                    initialAttachments={comment.attachments}
                    autoFocus
                    onCancel={() => setEditingId(null)}
                    onSubmit={async (input) => {
                      await updateWikiComment(pageId, thread.id, comment.id, input)
                      setEditingId(null)
                      await refresh()
                    }}
                  />
                ) : (
                  <RichContent html={comment.bodyHtml} attachments={comment.attachments} className="text-sm" />
                )}
              </div>
            </div>
          )
        })}
      </div>

      {canReply && (
        <div className="mt-3" onClick={(event) => event.stopPropagation()}>
          {replying ? (
            <CommentComposer
              placeholder="Reply... (@ to mention)"
              submitLabel="Reply"
              autoFocus
              onCancel={() => setReplying(false)}
              onSubmit={async (input) => {
                await replyToWikiComment(pageId, thread.id, input)
                setReplying(false)
                await refresh()
              }}
            />
          ) : (
            <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setReplying(true)}>
              Reply
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

export function WikiCommentsPanel({
  pageId,
  open,
  onOpenChange,
  currentUserId,
  canEdit,
  canReply,
  isSpaceAdmin,
  draft,
  onDraftSaved,
  onDraftCancelled,
  activeThreadId,
  onActivate,
  anchoredIds,
  onThreadDeleted,
}: {
  pageId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  currentUserId: string
  canEdit: boolean
  canReply: boolean
  isSpaceAdmin: boolean
  draft: WikiCommentDraft | null
  onDraftSaved: (threadId: string) => void
  onDraftCancelled: (threadId: string) => void
  activeThreadId: string | null
  onActivate: (threadId: string) => void
  anchoredIds: Set<string>
  onThreadDeleted: (threadId: string) => void
}) {
  const queryClient = useQueryClient()
  const commentsQuery = useQuery(wikiCommentsQueryOptions(pageId))
  const [tab, setTab] = useState<"open" | "resolved">("open")

  const threads = useMemo(() => commentsQuery.data?.threads ?? [], [commentsQuery.data])
  const users = commentsQuery.data?.users ?? {}
  const activeThread = threads.find((thread) => thread.id === activeThreadId)
  // Opening a resolved discussion (from the page or a notification) shows it.
  const shownTab = activeThread ? (activeThread.resolved ? "resolved" : "open") : tab
  const visible = threads
    .filter((thread) => thread.resolved === (shownTab === "resolved"))
    .sort((a, b) => Number(anchoredIds.has(b.id)) - Number(anchoredIds.has(a.id)))

  return (
    <Sheet open={open} onOpenChange={onOpenChange} modal={false}>
      <SheetContent
        side="right"
        className="w-full gap-0 p-0 sm:max-w-md"
        // The page stays usable: clicking commented text switches discussions.
        onInteractOutside={(event) => event.preventDefault()}
      >
        <SheetHeader className="border-b px-5 py-4 pr-12">
          <SheetTitle>Comments</SheetTitle>
          <SheetDescription>Select text on the page and choose Comment to start a discussion.</SheetDescription>
        </SheetHeader>

        <div className="border-b px-5 py-2">
          <Tabs
            value={shownTab}
            onValueChange={(value) => {
              setTab(value as "open" | "resolved")
              if (activeThread) onActivate("")
            }}
          >
            <TabsList>
              <TabsTrigger value="open">Open</TabsTrigger>
              <TabsTrigger value="resolved">Resolved</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {draft && (
            <div className="rounded-lg border border-amber-400/70 bg-background p-3 ring-1 ring-amber-400/40">
              <p className="mb-2 line-clamp-2 border-l-2 border-amber-400 pl-2 text-xs italic text-muted-foreground">
                {draft.quote}
              </p>
              <CommentComposer
                placeholder="Add a comment... (@ to mention)"
                submitLabel="Comment"
                autoFocus
                onCancel={() => onDraftCancelled(draft.threadId)}
                onSubmit={async (input) => {
                  await createWikiCommentThread(pageId, { ...input, threadId: draft.threadId, quote: draft.quote })
                  await queryClient.invalidateQueries({ queryKey: wikiKeys.comments(pageId) })
                  setTab("open")
                  onDraftSaved(draft.threadId)
                }}
              />
            </div>
          )}

          {commentsQuery.isPending ? (
            <div className="flex justify-center py-12">
              <Spinner className="size-5" />
            </div>
          ) : visible.length === 0 && !draft ? (
            <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-muted-foreground">
              <MessageSquareIcon className="size-6 opacity-50" />
              {shownTab === "open" ? "No Open Comments" : "No Resolved Comments"}
            </div>
          ) : (
            visible.map((thread) => (
              <ThreadCard
                key={thread.id}
                pageId={pageId}
                thread={thread}
                users={users}
                anchored={anchoredIds.has(thread.id)}
                active={thread.id === activeThreadId}
                currentUserId={currentUserId}
                canResolve={canEdit || thread.createdByUserId === currentUserId}
                canReply={canReply}
                isSpaceAdmin={isSpaceAdmin}
                onActivate={() => onActivate(thread.id)}
                onThreadDeleted={onThreadDeleted}
              />
            ))
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
