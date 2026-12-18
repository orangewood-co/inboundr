import { useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { FileUpIcon } from "lucide-react"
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
import { Spinner } from "@/components/ui/spinner"
import { uploadEditorFile } from "@/lib/editor-files"
import { importWikiPages, wikiKeys } from "@/lib/wiki"

export interface WikiImportTarget {
  spaceId: string
  parentId: string | null
  /** Shown in the description ("into Engineering"). */
  label: string
}

/** Browsers often leave .md/.zip types blank; uploads need a real one. */
function withContentType(file: File) {
  const name = file.name.toLowerCase()
  const type = name.endsWith(".zip")
    ? "application/zip"
    : name.endsWith(".md") || name.endsWith(".markdown")
      ? "text/markdown"
      : name.endsWith(".txt")
        ? "text/plain"
        : file.type
  return type === file.type ? file : new File([file], file.name, { type })
}

/** Imports Markdown files or Notion/Obsidian zip exports as pages. */
export function WikiImportDialog({
  target,
  onOpenChange,
}: {
  target: WikiImportTarget | null
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)

  const close = (open: boolean) => {
    if (busy) return
    if (!open) setFile(null)
    onOpenChange(open)
  }

  const run = async () => {
    if (!file || !target) return
    setBusy(true)
    try {
      const upload = await uploadEditorFile(withContentType(file), "wiki")
      const result = await importWikiPages({
        key: upload.key,
        fileName: file.name,
        spaceId: target.spaceId,
        parentId: target.parentId,
      })
      await queryClient.invalidateQueries({ queryKey: wikiKeys.navigation })
      toast.success(
        `Imported ${result.imported} ${result.imported === 1 ? "page" : "pages"}` +
          (result.skipped.length > 0 ? ` (${result.skipped.length} skipped)` : "")
      )
      setFile(null)
      onOpenChange(false)
      const first = result.rootPageIds[0]
      if (first) void navigate({ to: "/wiki/$pageId", params: { pageId: first } })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Import failed")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={target !== null} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Import Pages</DialogTitle>
          <DialogDescription>
            Into {target?.label ?? "this space"}. Upload a Markdown file, or a .zip of a Notion export (Markdown &amp;
            CSV) or an Obsidian vault. Folders become sub-pages and links between notes are kept.
          </DialogDescription>
        </DialogHeader>

        <button
          type="button"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
          className="flex w-full flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center hover:bg-muted/40 disabled:opacity-60"
        >
          <FileUpIcon className="size-6 text-muted-foreground" />
          {file ? (
            <span className="max-w-full truncate text-sm font-medium">{file.name}</span>
          ) : (
            <span className="text-sm text-muted-foreground">Choose a .md, .txt or .zip file (up to 15 MB)</span>
          )}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept=".md,.markdown,.txt,.zip"
          className="hidden"
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null)
            event.target.value = ""
          }}
        />

        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => close(false)}>
            Cancel
          </Button>
          <Button type="button" disabled={!file || busy} onClick={() => void run()}>
            {busy && <Spinner />}
            {busy ? "Importing..." : "Import"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
