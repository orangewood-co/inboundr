import { useCallback, useRef, useState } from "react"
import { Document, Page, pdfjs } from "react-pdf"
import { AlertCircleIcon, ExternalLinkIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

// Same worker the shared PdfViewer uses; set here too so this module works on its own.
pdfjs.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`

/** A4 height / width, used to size placeholders before a page has rendered. */
const PAGE_RATIO = 1.414
const MAX_PAGE_WIDTH = 760

/**
 * Live preview of a generated PDF. A new document is rendered off-screen and
 * only swapped in once every page has painted, so the reader keeps their
 * scroll position and never sees a blank flash between refreshes.
 */
export function NdaNewPreview({
  url,
  refreshing,
  error,
  onRetry,
  idleMessage,
  className,
}: {
  url: string | null
  refreshing: boolean
  error: string | null
  onRetry: () => void
  /** Shown instead of the loading state when there is nothing to render yet. */
  idleMessage?: string
  className?: string
}) {
  const [width, setWidth] = useState(0)
  const [shownUrl, setShownUrl] = useState<string | null>(null)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)

  const measureRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    const observer = new ResizeObserver((entries) => {
      const next = Math.floor(entries[0]?.contentRect.width ?? 0)
      if (next > 0) setWidth(Math.min(next, MAX_PAGE_WIDTH))
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const visibleUrl = shownUrl ?? url
  const pendingUrl = url && visibleUrl !== url ? url : null
  const layers = [visibleUrl, pendingUrl].filter((value): value is string => Boolean(value))
  const renderFailed = Boolean(url && failedUrl === url)
  const busy = refreshing || Boolean(pendingUrl)

  return (
    <div className={cn("flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card", className)}>
      <div className="flex items-center justify-between gap-2 border-b px-4 py-2.5">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">Preview</h2>
          {busy && url ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
              <Spinner className="size-3" />
              Updating…
            </span>
          ) : null}
        </div>
        {url ? (
          <Button variant="ghost" size="xs" asChild>
            <a href={url} target="_blank" rel="noopener noreferrer">
              <ExternalLinkIcon />
              Open
            </a>
          </Button>
        ) : null}
      </div>

      {(error || renderFailed) && url ? (
        <div className="flex items-center gap-2 border-b bg-destructive/5 px-4 py-2 text-xs text-destructive">
          <AlertCircleIcon className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1">
            {error ?? "Couldn't display the latest preview."} Showing the last version.
          </span>
          <Button variant="ghost" size="xs" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto bg-muted/40">
        <div ref={measureRef} className="relative p-4">
          {!url ? (
            error ? (
              <div className="flex flex-col items-center gap-3 px-4 py-16 text-center">
                <AlertCircleIcon className="size-5 text-destructive" />
                <p className="text-sm text-destructive">{error}</p>
                <Button variant="outline" size="sm" onClick={onRetry}>
                  Try Again
                </Button>
              </div>
            ) : idleMessage ? (
              <p className="px-4 py-16 text-center text-sm text-muted-foreground">{idleMessage}</p>
            ) : (
              <PagePlaceholder width={width} label="Generating preview…" />
            )
          ) : width > 0 ? (
            layers.map((layerUrl) => (
              <PreviewDocument
                key={layerUrl}
                url={layerUrl}
                width={width}
                hidden={layerUrl !== visibleUrl}
                onReady={() => setShownUrl(layerUrl)}
                onFailed={() => setFailedUrl(layerUrl)}
              />
            ))
          ) : null}
        </div>
      </div>
    </div>
  )
}

function PreviewDocument({
  url,
  width,
  hidden,
  onReady,
  onFailed,
}: {
  url: string
  width: number
  hidden: boolean
  onReady: () => void
  onFailed: () => void
}) {
  const [numPages, setNumPages] = useState(0)
  const [failed, setFailed] = useState(false)
  const renderedPages = useRef(new Set<number>())

  function handleRendered(pageNumber: number) {
    renderedPages.current.add(pageNumber)
    if (numPages > 0 && renderedPages.current.size >= numPages) onReady()
  }

  return (
    <div
      aria-hidden={hidden || undefined}
      className={cn(hidden && "pointer-events-none invisible absolute inset-x-4 top-4")}
    >
      {failed && !hidden ? (
        <div className="flex flex-col items-center gap-2 px-4 py-16 text-center">
          <AlertCircleIcon className="size-5 text-destructive" />
          <p className="text-sm text-destructive">Couldn't display this preview.</p>
        </div>
      ) : (
        <Document
          file={url}
          onLoadSuccess={(pdf) => setNumPages(pdf.numPages)}
          onLoadError={() => {
            setFailed(true)
            onFailed()
          }}
          loading={<PagePlaceholder width={width} />}
          error={<span />}
          className="flex flex-col items-center gap-4"
        >
          {Array.from({ length: numPages }, (_, index) => (
            <div key={index} className="overflow-hidden rounded-sm bg-white shadow-sm ring-1 ring-border">
              <Page
                pageNumber={index + 1}
                width={width}
                renderTextLayer={false}
                renderAnnotationLayer={false}
                loading={<PagePlaceholder width={width} />}
                onRenderSuccess={() => handleRendered(index + 1)}
              />
            </div>
          ))}
        </Document>
      )}
    </div>
  )
}

function PagePlaceholder({ width, label }: { width: number; label?: string }) {
  const safeWidth = width > 0 ? width : 480
  return (
    <div className="relative mx-auto" style={{ width: safeWidth, height: Math.round(safeWidth * PAGE_RATIO) }}>
      <Skeleton className="size-full rounded-sm" />
      {label ? (
        <span className="absolute inset-0 flex items-center justify-center gap-2 text-xs text-muted-foreground">
          <Spinner className="size-3.5" />
          {label}
        </span>
      ) : null}
    </div>
  )
}
