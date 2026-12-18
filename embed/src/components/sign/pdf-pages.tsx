import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { Document, type DocumentProps, Page, pdfjs } from "react-pdf"
import "react-pdf/dist/Page/TextLayer.css"

type LoadedPdf = Parameters<NonNullable<DocumentProps["onLoadSuccess"]>>[0]

export interface PageSize {
  width: number
  height: number
}

// The worker and the files pdf.js fetches while rendering are served from this
// app's own origin by the pdfjsAssets plugin (vite.config.ts), in a folder
// named after the pdf.js version bundled here, so the two always match.
const PDFJS_ASSETS = new URL(`/pdfjs/${pdfjs.version}/`, window.location.origin).href

// Parsing runs in a worker so scrolling stays smooth while a document opens.
// Where a worker can't start, pdf.js imports the same file on the main thread.
pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS_ASSETS}pdf.worker.min.js`

const OPTIONS = {
  verbosity: pdfjs.VerbosityLevel.ERRORS,
  isEvalSupported: false,
  // JPEG 2000 images (common in scans) are decoded with this wasm module.
  wasmUrl: `${PDFJS_ASSETS}wasm/`,
  // Predefined CMaps, which documents in CJK and other scripts rely on for text.
  cMapUrl: `${PDFJS_ASSETS}cmaps/`,
  cMapPacked: true,
  // Stand-ins for the standard 14 fonts when a document doesn't embed them.
  standardFontDataUrl: `${PDFJS_ASSETS}standard_fonts/`,
  // Colour profile for CMYK images.
  iccUrl: `${PDFJS_ASSETS}iccs/`,
}

// iOS leaves any canvas over 16,777,216 pixels blank, so a page drawn at full
// device resolution while zoomed in on an iPad would never appear.
const MAX_CANVAS_PIXELS = 16_000_000

function canvasPixelRatio(width: number, height: number): number {
  const device = window.devicePixelRatio || 1
  return Math.min(device, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, width * height)))
}

export interface PdfPagesProps {
  bytes: ArrayBuffer
  /** CSS pixel width every page is rendered at. */
  pageWidth: number
  /** Scroll container used to decide which pages are close enough to render. */
  scrollRoot: HTMLElement | null
  /** `pageSize` is the page in PDF points, as the server stamps it. */
  renderPageOverlay?: (pageIndex: number, pageSize: PageSize) => ReactNode
  onLoaded?: (pageCount: number) => void
  loading: ReactNode
  /** Shown when the document can't be opened. */
  error: ReactNode
}

export default function PdfPages({
  bytes,
  pageWidth,
  scrollRoot,
  renderPageOverlay,
  onLoaded,
  loading,
  error,
}: PdfPagesProps) {
  // pdf.js transfers (detaches) the buffer it is handed, so it gets a copy and
  // the cached original stays usable for the next mount.
  const file = useMemo(() => ({ data: new Uint8Array(bytes.slice(0)) }), [bytes])
  const [sizes, setSizes] = useState<PageSize[] | null>(null)
  const [failed, setFailed] = useState(false)
  const onLoadedRef = useRef(onLoaded)

  useEffect(() => {
    onLoadedRef.current = onLoaded
  })

  function handleLoad(pdf: LoadedPdf) {
    // Real page sizes up front let every placeholder be laid out exactly,
    // so scrolling and field positions are right before pages render.
    const tasks = Array.from({ length: pdf.numPages }, (_, index) =>
      pdf.getPage(index + 1).then((page) => {
        const viewport = page.getViewport({ scale: 1 })
        return { width: viewport.width, height: viewport.height }
      })
    )
    Promise.all(tasks).then(
      (result) => {
        setSizes(result)
        onLoadedRef.current?.(result.length)
      },
      () => setFailed(true)
    )
  }

  if (failed) return <>{error}</>

  return (
    <Document
      file={file}
      options={OPTIONS}
      onLoadSuccess={handleLoad}
      onLoadError={() => setFailed(true)}
      loading={loading}
      error={error}
      className="contents"
    >
      {sizes
        ? sizes.map((size, index) => (
            <PageSlot
              key={index}
              index={index}
              total={sizes.length}
              size={size}
              width={pageWidth}
              scrollRoot={scrollRoot}
              overlay={renderPageOverlay?.(index, size)}
            />
          ))
        : loading}
    </Document>
  )
}

interface PageSlotProps {
  index: number
  total: number
  size: PageSize
  width: number
  scrollRoot: HTMLElement | null
  overlay: ReactNode
}

function PageSlot({ index, total, size, width, scrollRoot, overlay }: PageSlotProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(index < 2)

  useEffect(() => {
    const element = ref.current
    if (!element) return
    // Only pages within a screen or so of the viewport keep a canvas, which
    // keeps memory flat on long documents.
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: scrollRoot,
      rootMargin: "150% 0px",
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [scrollRoot])

  const height = (width * size.height) / size.width
  return (
    <div
      ref={ref}
      data-page-index={index}
      role="group"
      aria-label={`Page ${index + 1} of ${total}`}
      className="sign-page relative shrink-0 bg-white shadow-[0_1px_2px_rgb(28_25_23/0.06),0_10px_30px_-14px_rgb(28_25_23/0.25)] ring-1 ring-stone-900/[0.06]"
      style={{ width, height, "--page-scale": String(width / size.width) } as CSSProperties}
    >
      <span
        aria-hidden
        className="absolute inset-0 flex items-center justify-center text-xs font-medium tracking-wide text-stone-300"
      >
        Page {index + 1}
      </span>
      {near ? (
        <Page
          pageIndex={index}
          width={width}
          devicePixelRatio={canvasPixelRatio(width, height)}
          renderAnnotationLayer={false}
          renderTextLayer
          loading={null}
          error={null}
        />
      ) : null}
      {overlay}
    </div>
  )
}
