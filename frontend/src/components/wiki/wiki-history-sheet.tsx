import { useMemo, useRef, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { format, isToday, isYesterday } from "date-fns"
import { HistoryIcon, RotateCcwIcon } from "lucide-react"
import { toast } from "sonner"

import { WikiEditor, type WikiEditorHandle } from "@/components/wiki/wiki-editor"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"
import {
  getWikiVersion,
  restoreWikiVersion,
  wikiKeys,
  wikiPageTitle,
  wikiVersionsQueryOptions,
  type WikiPage,
  type WikiVersion,
} from "@/lib/wiki"

function versionLabel(value: string) {
  const date = new Date(value)
  if (isToday(date)) return `Today, ${format(date, "h:mm a")}`
  if (isYesterday(date)) return `Yesterday, ${format(date, "h:mm a")}`
  return format(date, "d MMM yyyy, h:mm a")
}

const noop = () => {}

export function WikiHistorySheet({
  pageId,
  open,
  onOpenChange,
  canRestore,
  onRestored,
}: {
  pageId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  canRestore: boolean
  /** Called with the page as saved after a restore, so the editor can reload it. */
  onRestored: (page: WikiPage) => void
}) {
  const queryClient = useQueryClient()
  const versionsQuery = useQuery({ ...wikiVersionsQueryOptions(pageId), enabled: open })
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [restoring, setRestoring] = useState(false)
  const previewRef = useRef<WikiEditorHandle | null>(null)

  const versions = useMemo(() => versionsQuery.data?.versions ?? [], [versionsQuery.data])
  const users = versionsQuery.data?.users ?? {}
  // Until the user picks one, preview the newest version.
  const activeId = selectedId ?? versions[0]?.id ?? null

  const versionQuery = useQuery({
    queryKey: [...wikiKeys.versions(pageId), activeId],
    queryFn: () => getWikiVersion(pageId, activeId!),
    enabled: open && Boolean(activeId),
    // An editing session keeps updating its version, so always load it fresh.
    staleTime: 0,
    gcTime: 0,
  })
  const version: WikiVersion | null = versionQuery.data?.version ?? null
  const loadingVersion = versionQuery.isFetching

  const handleOpenChange = (next: boolean) => {
    if (!next) setSelectedId(null)
    onOpenChange(next)
  }

  async function handleRestore() {
    if (!version) return
    if (!window.confirm("Restore this version? The current content will be kept in the history.")) return
    setRestoring(true)
    try {
      const { page } = await restoreWikiVersion(pageId, version.id)
      await queryClient.invalidateQueries({ queryKey: wikiKeys.versions(pageId) })
      void queryClient.invalidateQueries({ queryKey: wikiKeys.navigation })
      onRestored(page)
      toast.success("Version restored")
      handleOpenChange(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to restore the version")
    } finally {
      setRestoring(false)
    }
  }

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent side="right" className="w-full gap-0 p-0 sm:max-w-4xl">
        <SheetHeader className="border-b px-5 py-4">
          <SheetTitle className="flex items-center gap-2">
            <HistoryIcon className="size-4" />
            Page History
          </SheetTitle>
          <SheetDescription>
            A new version is kept for each editing session. Restoring keeps the current content in history too.
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <div className="max-h-48 shrink-0 overflow-y-auto border-b p-2 md:max-h-none md:w-64 md:border-b-0 md:border-r">
            {versionsQuery.isPending ? (
              <div className="flex justify-center py-8">
                <Spinner className="size-4" />
              </div>
            ) : versions.length === 0 ? (
              <p className="px-2 py-8 text-center text-sm text-muted-foreground">No history yet.</p>
            ) : (
              versions.map((entry, index) => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => setSelectedId(entry.id)}
                  className={cn(
                    "flex w-full flex-col items-start rounded-md px-3 py-2 text-left hover:bg-muted/60",
                    activeId === entry.id && "bg-muted"
                  )}
                >
                  <span className="text-sm font-medium">{versionLabel(entry.updatedAt)}</span>
                  <span className="text-xs text-muted-foreground">
                    {users[entry.authorUserId]?.name ?? "Someone"}
                    {entry.reason === "restore" ? " · Restored" : ""}
                    {index === 0 ? " · Current" : ""}
                  </span>
                </button>
              ))
            )}
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {version && (
              <div className="flex items-center justify-between gap-3 border-b px-5 py-2.5">
                <p className="truncate text-sm text-muted-foreground">
                  {version.icon ? `${version.icon} ` : ""}
                  {wikiPageTitle(version)}
                </p>
                {canRestore && versions[0]?.id !== version.id && (
                  <Button type="button" size="sm" disabled={restoring} onClick={() => void handleRestore()}>
                    {restoring ? <Spinner /> : <RotateCcwIcon />}
                    Restore This Version
                  </Button>
                )}
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
              {loadingVersion && !version ? (
                <div className="flex justify-center py-12">
                  <Spinner className="size-5" />
                </div>
              ) : version ? (
                <WikiEditor
                  key={version.id}
                  editorRef={previewRef}
                  pageId={pageId}
                  initialHtml={version.contentHtml}
                  editable={false}
                  linkedPages={{}}
                  openPage={noop}
                  openRecord={noop}
                />
              ) : versionQuery.isError ? (
                <p className="py-12 text-center text-sm text-muted-foreground">This version couldn&apos;t be loaded.</p>
              ) : null}
            </div>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}
