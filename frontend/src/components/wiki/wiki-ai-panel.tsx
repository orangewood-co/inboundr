import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { Editor } from "@tiptap/react"
import type { Transaction } from "@tiptap/pm/state"
import { CopyIcon, RotateCcwIcon, SendHorizontalIcon, SparklesIcon, SquareIcon, XIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { copyToClipboard } from "@/lib/utils"
import { streamWikiAi, type WikiAiAction } from "@/lib/wiki"
import { wikiMarkdownToHtml } from "@/lib/wiki-markdown"

export interface WikiAiRequest {
  action: WikiAiAction
  label: string
  /** The selection the result replaces or goes below (empty = cursor). */
  from: number
  to: number
  /** Selected content as Markdown. */
  selection: string
  /** Text before the cursor ("continue"). */
  before?: string
  /** Ask for an instruction or question before running. */
  needsPrompt?: boolean
  promptPlaceholder?: string
}

/** Actions whose result answers rather than rewrites (offered as an insert, not a replace). */
const ANSWER_ACTIONS: WikiAiAction[] = ["ask", "summarize", "action-items"]

export function WikiAiPanel({
  editor,
  pageId,
  request,
  onClose,
}: {
  editor: Editor
  pageId: string
  request: WikiAiRequest
  onClose: () => void
}) {
  const [prompt, setPrompt] = useState("")
  const [result, setResult] = useState("")
  const [status, setStatus] = useState<"prompt" | "streaming" | "done" | "error">(
    request.needsPrompt ? "prompt" : "streaming"
  )
  const abortRef = useRef<AbortController | null>(null)
  // Where the result lands, kept in step with edits made while it streams.
  const rangeRef = useRef({ from: request.from, to: request.to })

  useEffect(() => {
    const track = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return
      rangeRef.current = {
        from: transaction.mapping.map(rangeRef.current.from, -1),
        to: transaction.mapping.map(rangeRef.current.to, 1),
      }
    }
    editor.on("transaction", track)
    return () => {
      editor.off("transaction", track)
    }
  }, [editor])

  const run = useCallback(
    async (instruction?: string) => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      setResult("")
      setStatus("streaming")
      try {
        await streamWikiAi(
          pageId,
          {
            action: request.action,
            selection: request.selection || undefined,
            before: request.before,
            prompt: instruction,
          },
          setResult,
          controller.signal
        )
        if (!controller.signal.aborted) setStatus("done")
      } catch (err) {
        if (controller.signal.aborted) return
        setStatus("error")
        toast.error(err instanceof Error ? err.message : "AI is unavailable right now")
      }
    },
    [pageId, request]
  )

  // Actions without a prompt start right away.
  const startedRef = useRef(false)
  useEffect(() => {
    if (request.needsPrompt || startedRef.current) return
    startedRef.current = true
    void run()
  }, [request.needsPrompt, run])

  useEffect(() => () => abortRef.current?.abort(), [])

  const html = useMemo(() => (result.trim() ? wikiMarkdownToHtml(result) : ""), [result])
  const hasSelection = request.to > request.from
  const isAnswer = ANSWER_ACTIONS.includes(request.action)

  const insert = (mode: "replace" | "below") => {
    if (!html || editor.isDestroyed) return
    const { from, to } = rangeRef.current
    const size = editor.state.doc.content.size
    try {
      if (mode === "replace" && to > from) {
        editor.chain().focus().insertContentAt({ from, to: Math.min(to, size) }, html).run()
      } else {
        // Below the block the selection (or cursor) ends in.
        const $to = editor.state.doc.resolve(Math.min(to, size))
        const position = $to.depth >= 1 ? $to.after(1) : Math.min(to, size)
        editor.chain().focus().insertContentAt(position, html).run()
      }
      onClose()
    } catch {
      toast.error("Couldn't insert the result")
    }
  }

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-4">
      <div className="pointer-events-auto flex max-h-[60vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border bg-popover shadow-xl">
        <div className="flex items-center gap-2 border-b px-4 py-2.5">
          <SparklesIcon className="size-4 text-violet-500" />
          <span className="flex-1 truncate text-sm font-medium">{request.label}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Close"
            onClick={() => {
              abortRef.current?.abort()
              onClose()
            }}
          >
            <XIcon />
          </Button>
        </div>

        {status === "prompt" ? (
          <form
            className="flex items-end gap-2 p-3"
            onSubmit={(event) => {
              event.preventDefault()
              if (prompt.trim()) void run(prompt.trim())
            }}
          >
            <textarea
              autoFocus
              rows={2}
              value={prompt}
              placeholder={request.promptPlaceholder ?? "Tell AI what to write..."}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault()
                  if (prompt.trim()) void run(prompt.trim())
                }
                if (event.key === "Escape") onClose()
              }}
              className="min-h-0 flex-1 resize-none rounded-md border bg-background px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
            />
            <Button type="submit" size="icon" aria-label="Generate" disabled={!prompt.trim()}>
              <SendHorizontalIcon />
            </Button>
          </form>
        ) : (
          <>
            <div className="min-h-16 flex-1 overflow-y-auto px-4 py-3">
              {html ? (
                <div className="wiki-content text-sm" dangerouslySetInnerHTML={{ __html: html }} />
              ) : status === "streaming" ? (
                <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                  <Spinner className="size-3.5" />
                  Thinking...
                </span>
              ) : (
                <p className="text-sm text-muted-foreground">No result.</p>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-2.5">
              {status === "streaming" ? (
                <Button type="button" size="sm" variant="outline" onClick={() => abortRef.current?.abort()}>
                  <SquareIcon />
                  Stop
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => void run(prompt.trim() || undefined)}
                  >
                    <RotateCcwIcon />
                    Try Again
                  </Button>
                  {isAnswer && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={!result.trim()}
                      onClick={() => copyToClipboard(result.trim(), "Copied")}
                    >
                      <CopyIcon />
                      Copy
                    </Button>
                  )}
                  {hasSelection && !isAnswer && (
                    <Button type="button" size="sm" variant="outline" disabled={!html} onClick={() => insert("below")}>
                      Insert Below
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    disabled={!html}
                    onClick={() => insert(hasSelection && !isAnswer ? "replace" : "below")}
                  >
                    {hasSelection && !isAnswer ? "Replace Selection" : "Insert"}
                  </Button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
