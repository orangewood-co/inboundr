import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { Document, type DocumentProps, Page, pdfjs } from "react-pdf"
import "react-pdf/dist/Page/TextLayer.css"

type LoadedPdf = Parameters<NonNullable<DocumentProps["onLoadSuccess"]>>[0]

export interface PageSize {
  width: number
  height: number
}

const OPTIONS = {
  verbosity: pdfjs.VerbosityLevel.ERRORS,
  isEvalSupported: false,
}

export interface PdfPagesProps {
  bytes: ArrayBuffer
  /** CSS pixel width every page is rendered at. */
  pageWidth: number
  /** Scroll container used to decide which pages are close enough to render. */
  scrollRoot: HTMLElement | null
  renderPageOverlay?: (pageIndex: number) => ReactNode
  onLoaded?: (pageCount: number) => void
  loading: ReactNode
  renderError: (retry: () => void) => ReactNode
}

export default function PdfPages(props: PdfPagesProps) {
  const [attempt, setAttempt] = useState(0)
  return <PdfDocument key={attempt} {...props} onRetry={() => setAttempt((value) => value + 1)} />
}

function PdfDocument({
  bytes,
  pageWidth,
  scrollRoot,
  renderPageOverlay,
  onLoaded,
  loading,
  renderError,
  onRetry,
}: PdfPagesProps & { onRetry: () => void }) {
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

  if (failed) return <>{renderError(onRetry)}</>

  return (
    <Document
      file={file}
      options={OPTIONS}
      onLoadSuccess={handleLoad}
      onLoadError={() => setFailed(true)}
      loading={loading}
      error={renderError(onRetry)}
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
              overlay={renderPageOverlay?.(index)}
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
