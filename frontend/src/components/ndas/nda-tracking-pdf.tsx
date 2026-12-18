import { Fragment, useCallback, useEffect, useRef, useState } from "react"
import { Document, Page, pdfjs } from "react-pdf"
import "react-pdf/dist/Page/AnnotationLayer.css"
import "react-pdf/dist/Page/TextLayer.css"
import { AlertCircleIcon, BadgeCheckIcon, MinusIcon, PlusIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import { plural, type NdaFieldOverlay } from "./nda-tracking-utils"

pdfjs.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const
const DEFAULT_ZOOM_INDEX = 2
const MAX_PAGE_WIDTH = 860
const MIN_PAGE_WIDTH = 240
const PAGE_GUTTER = 48
const A4_ASPECT = 297 / 210

export interface NdaTrackingPdfProps {
  url: string
  /** Pages of the agreement itself; anything after them in a certified copy is the certificate. */
  documentPageCount: number
  certified: boolean
  overlays: NdaFieldOverlay[]
  onRetry: () => void
}

export default function NdaTrackingPdf({
  url,
  documentPageCount,
  certified,
  overlays,
  onRetry,
}: NdaTrackingPdfProps) {
  // Tagged with its URL so a newer copy never renders with the previous copy's page count.
  const [loadedPages, setLoadedPages] = useState<{ url: string; count: number } | null>(null)
  const [aspect, setAspect] = useState(A4_ASPECT)
  const [zoomIndex, setZoomIndex] = useState(DEFAULT_ZOOM_INDEX)
  const [containerWidth, setContainerWidth] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  const certificateRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width
      if (width) setContainerWidth(Math.round(width))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const handleLoadSuccess = useCallback(
    (pdf: { numPages: number }) => setLoadedPages({ url, count: pdf.numPages }),
    [url]
  )

  const handleFirstPage = useCallback((page: { originalWidth: number; originalHeight: number }) => {
    if (page.originalWidth > 0 && page.originalHeight > 0) {
      setAspect(page.originalHeight / page.originalWidth)
    }
  }, [])

  const numPages = loadedPages?.url === url ? loadedPages.count : 0
  const fitWidth = Math.min(Math.max(containerWidth - PAGE_GUTTER, MIN_PAGE_WIDTH), MAX_PAGE_WIDTH)
  const pageWidth = Math.round(fitWidth * ZOOM_STEPS[zoomIndex])

  const certificateStart = certified && numPages > documentPageCount ? documentPageCount : null
  const certificatePages = certificateStart === null ? 0 : numPages - certificateStart
  const agreementPages = certificateStart ?? numPages

  const placeholders = (
    <PagePlaceholders count={Math.max(loadedPages?.count ?? 0, 1)} width={pageWidth} aspect={aspect} />
  )

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
        {containerWidth > 0 ? (
          <Document
            file={url}
            onLoadSuccess={handleLoadSuccess}
            loading={placeholders}
            error={<PdfError onRetry={onRetry} />}
            className="flex min-w-fit flex-col items-center gap-6 px-6 pt-6 pb-20"
          >
            {Array.from({ length: numPages }, (_, index) => {
              const isCertificate = certificateStart !== null && index >= certificateStart
              const pageOverlays = isCertificate ? [] : overlays.filter((overlay) => overlay.page === index)
              return (
                <Fragment key={index}>
                  {index === certificateStart ? (
                    <div
                      ref={certificateRef}
                      className="flex scroll-mt-6 flex-col items-center gap-2 pt-2"
                      style={{ width: pageWidth }}
                    >
                      <div className="flex w-full items-center gap-3">
                        <span className="h-px flex-1 bg-success/30" />
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-success/10 px-3 py-1 text-xs font-semibold text-success">
                          <BadgeCheckIcon className="size-3.5" />
                          Certificate of Completion
                        </span>
                        <span className="h-px flex-1 bg-success/30" />
                      </div>
                      <p className="max-w-md text-center text-xs text-muted-foreground">
                        Added when the last party signed. It is not part of the agreement: it records who
                        signed, when, from which IP address, and the document&apos;s fingerprint.
                      </p>
                    </div>
                  ) : null}
                  <figure className="flex flex-col items-center gap-2">
                    <div
                      className={cn(
                        "relative overflow-hidden rounded-sm bg-white shadow-sm ring-1 ring-foreground/10",
                        isCertificate && "ring-2 ring-success/50"
                      )}
                      style={{ width: pageWidth }}
                    >
                      <Page
                        pageNumber={index + 1}
                        width={pageWidth}
                        onLoadSuccess={index === 0 ? handleFirstPage : undefined}
                        loading={<PagePlaceholder width={pageWidth} aspect={aspect} />}
                      />
                      {pageOverlays.map((overlay) => (
                        <div
                          key={overlay.id}
                          aria-hidden
                          title={overlay.title}
                          className="absolute flex items-start overflow-hidden rounded-[3px] border border-dashed"
                          style={{
                            left: `${overlay.x * 100}%`,
                            top: `${overlay.y * 100}%`,
                            width: `${overlay.width * 100}%`,
                            height: `${overlay.height * 100}%`,
                            borderColor: overlay.color,
                            backgroundColor: `${overlay.color}1a`,
                          }}
                        >
                          <span
                            className="truncate px-1 text-[9px] leading-tight font-semibold"
                            style={{ color: overlay.color }}
                          >
                            {overlay.label}
                          </span>
                        </div>
                      ))}
                    </div>
                    <figcaption
                      className={cn(
                        "text-[11px] tabular-nums text-muted-foreground",
                        isCertificate && "font-medium text-success"
                      )}
                    >
                      {isCertificate && certificateStart !== null
                        ? `Certificate page ${index - certificateStart + 1} of ${certificatePages}`
                        : `Page ${index + 1} of ${agreementPages}`}
                    </figcaption>
                  </figure>
                </Fragment>
              )
            })}
          </Document>
        ) : null}
      </div>

      {numPages > 0 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-4">
          <div className="pointer-events-auto flex items-center gap-1 rounded-full border bg-background/95 p-1 text-xs shadow-md backdrop-blur supports-backdrop-filter:bg-background/80">
            <span className="px-2 tabular-nums text-muted-foreground">
              {plural(agreementPages, "page")}
              {certificatePages > 0 ? ` + ${certificatePages}-page certificate` : ""}
            </span>
            {certificatePages > 0 ? (
              <Button
                variant="ghost"
                size="xs"
                className="rounded-full text-success hover:text-success"
                onClick={() =>
                  certificateRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
                }
              >
                <BadgeCheckIcon />
                Jump to Certificate
              </Button>
            ) : null}
            <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
            <Button
              variant="ghost"
              size="icon-xs"
              className="rounded-full"
              aria-label="Zoom out"
              disabled={zoomIndex === 0}
              onClick={() => setZoomIndex((current) => Math.max(0, current - 1))}
            >
              <MinusIcon />
            </Button>
            <button
              type="button"
              className="min-w-11 rounded-full px-1.5 py-0.5 text-center tabular-nums text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
              aria-label="Reset zoom to fit the width"
              onClick={() => setZoomIndex(DEFAULT_ZOOM_INDEX)}
            >
              {Math.round(ZOOM_STEPS[zoomIndex] * 100)}%
            </button>
            <Button
              variant="ghost"
              size="icon-xs"
              className="rounded-full"
              aria-label="Zoom in"
              disabled={zoomIndex === ZOOM_STEPS.length - 1}
              onClick={() => setZoomIndex((current) => Math.min(ZOOM_STEPS.length - 1, current + 1))}
            >
              <PlusIcon />
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function PagePlaceholder({ width, aspect }: { width: number; aspect: number }) {
  return (
    <div
      className="animate-pulse bg-muted"
      style={{ width, height: Math.round(width * aspect) }}
    />
  )
}

/** Keeps the scroll height stable while a newer copy of the document loads. */
function PagePlaceholders({ count, width, aspect }: { count: number; width: number; aspect: number }) {
  return (
    <div className="flex flex-col items-center gap-6">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="overflow-hidden rounded-sm ring-1 ring-foreground/10">
          <PagePlaceholder width={width} aspect={aspect} />
        </div>
      ))}
    </div>
  )
}

function PdfError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center gap-2 p-12 text-center">
      <AlertCircleIcon className="size-5 text-destructive" />
      <p className="text-sm font-medium">This PDF Couldn&apos;t Be Displayed</p>
      <p className="max-w-sm text-xs text-muted-foreground">
        The file downloaded but your browser could not render it. Try again, or download the original
        from the menu above.
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        Try Again
      </Button>
    </div>
  )
}
