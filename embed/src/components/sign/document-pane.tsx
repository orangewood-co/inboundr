import {
  createElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { DownloadIcon, FileTextIcon, MinusIcon, PlusIcon, RefreshCwIcon } from "lucide-react"

import { signingDocumentDownloadUrl } from "@/lib/sign-api"

import { ErrorBoundary } from "./error-boundary"
import { stepZoom, ZOOM_LEVELS } from "./format"
import { usePdfPages, useSigningDocument } from "./pdf-loader"
import type { PageSize } from "./pdf-pages"
import { buttonClass } from "./styles"
import { Spinner } from "./ui"

const MAX_FIT_WIDTH = 880
const LETTER_ASPECT = 11 / 8.5

interface DocumentPaneProps {
  token: string
  version: string
  /** Accessible name of the scrollable document region. */
  label: string
  zoom: number
  scrollRef: RefObject<HTMLDivElement | null>
  /** `pageSize` is the page in PDF points. */
  renderPageOverlay?: (pageIndex: number, pageSize: PageSize) => ReactNode
  onLoaded?: (pageCount: number) => void
  /** Called when the server withholds the document, so the session can say why. */
  onWithheld?: () => void
  /** Content above the pages, inside the same scroll container. */
  leading?: ReactNode
  trailing?: ReactNode
}

export function DocumentPane({
  token,
  version,
  label,
  zoom,
  scrollRef,
  renderPageOverlay,
  onLoaded,
  onWithheld,
  leading,
  trailing,
}: DocumentPaneProps) {
  const documentBytes = useSigningDocument(token, version, onWithheld)
  const pdf = usePdfPages()
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const [available, setAvailable] = useState(0)
  const anchor = useRef({ x: 0.5, y: 0 })
  const lastWidth = useRef(0)

  const attachRoot = useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef.current = node
      setRoot(node)
    },
    [scrollRef]
  )

  useEffect(() => {
    if (!root) return
    // The content box excludes the scrollbar and the safe-area padding.
    const observer = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width))
    observer.observe(root)
    return () => observer.disconnect()
  }, [root])

  const gutter = available < 640 ? 8 : 28
  const fitWidth = Math.max(0, Math.min(available - gutter * 2, MAX_FIT_WIDTH))
  const pageWidth = Math.floor(fitWidth * zoom)

  // Keeps the same part of the document in view when the page width changes
  // (zooming, rotating a phone, resizing the window).
  useLayoutEffect(() => {
    const previous = lastWidth.current
    lastWidth.current = pageWidth
    const container = scrollRef.current
    if (!container || !previous || previous === pageWidth) return
    container.scrollTop = anchor.current.y * container.scrollHeight - container.clientHeight / 2
    container.scrollLeft = anchor.current.x * container.scrollWidth - container.clientWidth / 2
  }, [pageWidth, scrollRef])

  function rememberAnchor() {
    const container = scrollRef.current
    if (!container || !container.scrollHeight) return
    anchor.current = {
      x: (container.scrollLeft + container.clientWidth / 2) / container.scrollWidth,
      y: (container.scrollTop + container.clientHeight / 2) / container.scrollHeight,
    }
  }

  const downloadUrl = signingDocumentDownloadUrl(token)
  const skeleton = <DocumentSkeleton width={fitWidth || 320} />

  let body: ReactNode
  if (documentBytes.status === "error" || pdf.failed) {
    body = (
      <DocumentError
        message={
          documentBytes.status === "error"
            ? documentBytes.error
            : "Part of this page didn't load. Check your connection and try again."
        }
        downloadUrl={downloadUrl}
        onRetry={() => {
          if (documentBytes.status === "error") documentBytes.retry()
          if (pdf.failed) pdf.retry()
        }}
      />
    )
  } else if (documentBytes.status === "loading" || !pdf.mod || !pageWidth) {
    body = skeleton
  } else {
    const failure = (
      <DocumentError
        message="This document couldn't be displayed in your browser. You can still download it."
        downloadUrl={downloadUrl}
        onRetry={documentBytes.reload}
      />
    )
    // The renderer can also throw while drawing; that must never take the
    // signer's work or the rest of the page down with it.
    body = (
      <ErrorBoundary key={documentBytes.generation} fallback={() => failure}>
        {createElement(pdf.mod.default, {
          bytes: documentBytes.bytes,
          pageWidth,
          scrollRoot: root,
          renderPageOverlay,
          onLoaded,
          loading: skeleton,
          error: failure,
        })}
      </ErrorBoundary>
    )
  }

  return (
    <div
      ref={attachRoot}
      onScroll={rememberAnchor}
      role="region"
      aria-label={label}
      tabIndex={0}
      className="relative min-h-0 flex-1 overflow-auto overscroll-contain bg-stone-200/60 pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] outline-none [scrollbar-gutter:stable] focus-visible:ring-2 focus-visible:ring-(--sign-accent-ring) focus-visible:ring-inset"
    >
      {leading}
      <div className="mx-auto flex w-max min-w-full flex-col items-center gap-3 sm:gap-5" style={{ padding: gutter }}>
        {body}
      </div>
      {trailing}
    </div>
  )
}

function DocumentSkeleton({ width }: { width: number }) {
  const height = width * LETTER_ASPECT
  return (
    <>
      <div
        role="status"
        className="flex shrink-0 items-center justify-center bg-white shadow-sm ring-1 ring-stone-900/5"
        style={{ width, height }}
      >
        <span className="flex flex-col items-center gap-3 text-sm font-medium text-stone-500">
          <Spinner className="size-5 text-stone-400" />
          Loading document…
        </span>
      </div>
      <div aria-hidden className="shrink-0 bg-white/60 ring-1 ring-stone-900/5" style={{ width, height }} />
    </>
  )
}

function DocumentError({ message, downloadUrl, onRetry }: { message: string; downloadUrl: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="my-6 w-[min(28rem,calc(100vw-2rem))] rounded-3xl bg-white p-6 text-center shadow-sm ring-1 ring-stone-900/5 sm:my-12 sm:p-8"
    >
      <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-stone-100 text-stone-500">
        <FileTextIcon aria-hidden className="size-6" />
      </span>
      <h2 className="mt-4 font-display text-lg font-semibold text-stone-900">We couldn't show the document</h2>
      <p className="mt-1.5 text-sm leading-relaxed text-stone-500">{message}</p>
      <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
        <button type="button" onClick={onRetry} className={buttonClass("primary")}>
          <RefreshCwIcon aria-hidden />
          Try again
        </button>
        <a href={downloadUrl} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary")}>
          <DownloadIcon aria-hidden />
          Download PDF
        </a>
      </div>
    </div>
  )
}

export function ZoomControls({ zoom, onZoom }: { zoom: number; onZoom: (zoom: number) => void }) {
  const min = ZOOM_LEVELS[0]
  const max = ZOOM_LEVELS[ZOOM_LEVELS.length - 1]
  const control =
    "inline-flex size-9 items-center justify-center rounded-lg text-stone-600 outline-none transition hover:bg-stone-100 hover:text-stone-900 focus-visible:ring-4 focus-visible:ring-stone-900/10 disabled:text-stone-300 [&_svg]:size-4"
  return (
    <div role="group" aria-label="Zoom" className="hidden items-center gap-0.5 rounded-xl border border-stone-200 bg-white p-0.5 md:flex">
      <button type="button" aria-label="Zoom out" disabled={zoom <= min} onClick={() => onZoom(stepZoom(zoom, -1))} className={control}>
        <MinusIcon aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => onZoom(1)}
        title="Fit to width"
        aria-label={`Zoom ${Math.round(zoom * 100)} percent. Reset to fit width`}
        className="inline-flex h-9 min-w-14 items-center justify-center rounded-lg px-1.5 text-xs font-semibold text-stone-700 tabular-nums outline-none hover:bg-stone-100 focus-visible:ring-4 focus-visible:ring-stone-900/10"
      >
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" aria-label="Zoom in" disabled={zoom >= max} onClick={() => onZoom(stepZoom(zoom, 1))} className={control}>
        <PlusIcon aria-hidden />
      </button>
    </div>
  )
}
