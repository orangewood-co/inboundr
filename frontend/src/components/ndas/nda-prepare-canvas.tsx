import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type UIEvent,
} from "react"
import { Document, Page, pdfjs } from "react-pdf"
import "react-pdf/dist/Page/AnnotationLayer.css"
import "react-pdf/dist/Page/TextLayer.css"
import {
  ChevronDownIcon,
  ChevronUpIcon,
  MoveHorizontalIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react"

import { ErrorState } from "@/components/list-states"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { fetchNdaDocument, type NdaField, type NdaFieldType } from "@/lib/ndas"
import { cn } from "@/lib/utils"

import { NdaFieldBox, NdaFieldGhost } from "./nda-field-box"
import {
  NDA_FIELD_SELECTOR,
  RESIZE_CURSORS,
  canvasPixelRatio,
  clamp,
  pageAtPoint,
  placementBox,
  readPdfPageSizes,
  resizeBox,
  type FieldBox,
  type PageSize,
  type PdfDocument,
  type ResizeHandle,
} from "./nda-prepare-utils"

pdfjs.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`

/** Page width (px) shown as 100%: US Letter at 96 dpi. */
const BASE_PAGE_WIDTH = 816
const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5]
/** Must match the gap-6 / p-6 classes on the page column. */
const PAGE_GAP = 24
const CANVAS_PADDING = 24
const MIN_PAGE_WIDTH = 240
const DRAG_THRESHOLD_PX = 3
const AUTOSCROLL_ZONE_PX = 48
const AUTOSCROLL_MAX_SPEED = 22
/** Scroll position is stored coarsely: it only decides which pages get a canvas. */
const SCROLL_QUANTUM_PX = 32

/** "auto" = fit width, but never larger than 100%. */
type ZoomMode = "auto" | "fit" | number

type SourceState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; blob: Blob }

interface PageLayout {
  pages: Array<{ top: number; height: number }>
}

/** Where the viewport center sits, so zooming keeps the same spot in view. */
interface ScrollAnchor {
  page: number
  offset: number
  horizontal: number
}

interface DragSessionBase {
  pointerId: number
  field: NdaField
  startX: number
  startY: number
  lastX: number
  lastY: number
  started: boolean
  preview: NdaField
}

interface MoveSession extends DragSessionBase {
  kind: "move"
  page: number
  /** Pointer offset from the field's top-left corner, in screen px. */
  grabX: number
  grabY: number
  widthPx: number
  heightPx: number
}

interface ResizeSession extends DragSessionBase {
  kind: "resize"
  handle: ResizeHandle
  /** Pointer position at the start, as page fractions. */
  originX: number
  originY: number
}

type DragSession = MoveSession | ResizeSession

interface DragState {
  field: NdaField
  cursor: string
}

interface HoverPoint {
  page: number
  x: number
  y: number
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

function pageRect(
  pages: Map<number, HTMLElement>,
  index: number
): DOMRect | null {
  return pages.get(index)?.getBoundingClientRect() ?? null
}

/** Page whose vertical span contains clientY; pointers in the gap between pages keep `fallback`. */
function pageIndexAtY(
  pages: Map<number, HTMLElement>,
  clientY: number,
  fallback: number
): number {
  for (const [index, element] of pages) {
    const rect = element.getBoundingClientRect()
    if (clientY >= rect.top && clientY <= rect.bottom) return index
  }
  return fallback
}

function computeDrag(
  session: DragSession,
  pages: Map<number, HTMLElement>,
  clientX: number,
  clientY: number
): NdaField {
  const { field } = session

  if (session.kind === "resize") {
    const rect = pageRect(pages, field.page)
    if (!rect) return session.preview
    const dx = (clientX - rect.left) / rect.width - session.originX
    const dy = (clientY - rect.top) / rect.height - session.originY
    return { ...field, ...resizeBox(field, session.handle, dx, dy) }
  }

  const page = pageIndexAtY(pages, clientY, session.page)
  const rect = pageRect(pages, page)
  if (!rect) return session.preview
  session.page = page
  // Keep the on-screen size when crossing onto a page of different proportions.
  const width =
    page === field.page
      ? field.width
      : Math.min(1, session.widthPx / rect.width)
  const height =
    page === field.page
      ? field.height
      : Math.min(1, session.heightPx / rect.height)
  return {
    ...field,
    page,
    width,
    height,
    x: clamp((clientX - session.grabX - rect.left) / rect.width, 0, 1 - width),
    y: clamp((clientY - session.grabY - rect.top) / rect.height, 0, 1 - height),
  }
}

function captureAnchor(
  element: HTMLElement,
  layout: PageLayout | null
): ScrollAnchor | null {
  if (!layout || layout.pages.length === 0) return null
  const center = element.scrollTop + element.clientHeight / 2
  let page = 0
  for (let index = 0; index < layout.pages.length; index++) {
    if (layout.pages[index].top > center) break
    page = index
  }
  const entry = layout.pages[page]
  return {
    page,
    offset: (center - entry.top) / entry.height,
    horizontal:
      element.scrollWidth > 0
        ? (element.scrollLeft + element.clientWidth / 2) / element.scrollWidth
        : 0.5,
  }
}

export interface NdaPrepareCanvasProps {
  ndaId: string
  /**
   * Pages the server counted (pdf-lib). pdf.js can see more on an unusual
   * PDF; those pages are shown but take no fields.
   */
  fieldPageLimit: number
  fields: NdaField[]
  signerColors: ReadonlyMap<string, string>
  signerNames: ReadonlyMap<string, string>
  selectedFieldId: string | null
  placingType: NdaFieldType | null
  placingColor: string
  placingSignerName: string
  onSelectField: (id: string | null) => void
  onMoveField: (field: NdaField) => void
  onPlaceField: (
    type: NdaFieldType,
    page: number,
    centerX: number,
    centerY: number
  ) => void
  onDuplicateField: (id: string) => void
  onRemoveField: (id: string) => void
  onPagesReady: (sizes: PageSize[]) => void
}

export function NdaPrepareCanvas({
  ndaId,
  fieldPageLimit,
  fields,
  signerColors,
  signerNames,
  selectedFieldId,
  placingType,
  placingColor,
  placingSignerName,
  onSelectField,
  onMoveField,
  onPlaceField,
  onDuplicateField,
  onRemoveField,
  onPagesReady,
}: NdaPrepareCanvasProps) {
  const [attempt, setAttempt] = useState(0)
  const [source, setSource] = useState<SourceState>({ status: "loading" })
  const [pageSizes, setPageSizes] = useState<PageSize[] | null>(null)
  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const [scrollTop, setScrollTop] = useState(0)
  const [zoom, setZoom] = useState<ZoomMode>("auto")
  const [drag, setDrag] = useState<DragState | null>(null)
  const [hover, setHover] = useState<HoverPoint | null>(null)

  const scrollRef = useRef<HTMLDivElement>(null)
  const pageElements = useRef(new Map<number, HTMLElement>())
  const sessionRef = useRef<DragSession | null>(null)
  const anchorRef = useRef<ScrollAnchor | null>(null)
  const autoScrollRef = useRef({ frame: 0, speed: 0 })

  useEffect(() => {
    const controller = new AbortController()
    fetchNdaDocument(ndaId, "original", controller.signal).then(
      (blob) => setSource({ status: "ready", blob }),
      (error: unknown) => {
        if (controller.signal.aborted) return
        setSource({
          status: "error",
          message: errorMessage(error, "Failed to load the document"),
        })
      }
    )
    return () => controller.abort()
  }, [ndaId, attempt])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width)
      const height = Math.round(entry.contentRect.height)
      setViewport((current) =>
        current.width === width && current.height === height
          ? current
          : { width, height }
      )
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const autoScroll = autoScrollRef.current
    return () => cancelAnimationFrame(autoScroll.frame)
  }, [])

  const availableWidth = Math.max(
    viewport.width - CANVAS_PADDING * 2,
    MIN_PAGE_WIDTH
  )
  const pageWidth =
    viewport.width === 0
      ? 0
      : Math.round(
          zoom === "fit"
            ? availableWidth
            : zoom === "auto"
              ? Math.min(availableWidth, BASE_PAGE_WIDTH)
              : BASE_PAGE_WIDTH * zoom
        )
  const scale = pageWidth / BASE_PAGE_WIDTH

  const layout = useMemo<PageLayout | null>(() => {
    if (!pageSizes || pageWidth === 0) return null
    let top = CANVAS_PADDING
    const pages = pageSizes.map((size) => {
      const height = Math.round((pageWidth * size.height) / size.width)
      const entry = { top, height }
      top += height + PAGE_GAP
      return entry
    })
    return { pages }
  }, [pageSizes, pageWidth])

  // Restore the scroll anchor after the page size changes (zoom or resize).
  useLayoutEffect(() => {
    const element = scrollRef.current
    const anchor = anchorRef.current
    if (!element || !layout || !anchor) return
    const entry = layout.pages[anchor.page]
    if (!entry) return
    element.scrollTop =
      entry.top + anchor.offset * entry.height - element.clientHeight / 2
    element.scrollLeft =
      anchor.horizontal * element.scrollWidth - element.clientWidth / 2
  }, [layout])

  const fieldsByPage = useMemo(() => {
    const map = new Map<number, NdaField[]>()
    for (const field of fields) {
      const list = map.get(field.page)
      if (list) list.push(field)
      else map.set(field.page, [field])
    }
    return map
  }, [fields])

  // Only pages within a screen of the viewport get a pdf.js canvas.
  const renderTop = scrollTop - viewport.height
  const renderBottom = scrollTop + viewport.height * 2
  const viewCenter = scrollTop + viewport.height / 2
  let currentPage = 0
  if (layout) {
    for (let index = 0; index < layout.pages.length; index++) {
      if (layout.pages[index].top > viewCenter) break
      currentPage = index
    }
  }
  const pageCount = pageSizes?.length ?? 0

  const handleLoadSuccess = useCallback(
    (pdf: PdfDocument) => {
      readPdfPageSizes(pdf).then(
        (sizes) => {
          setPageSizes(sizes)
          onPagesReady(sizes)
        },
        (error: unknown) =>
          setSource({
            status: "error",
            message: errorMessage(error, "Failed to read the document"),
          })
      )
    },
    [onPagesReady]
  )

  const handleLoadError = useCallback((error: Error) => {
    setSource({
      status: "error",
      message: errorMessage(error, "This PDF could not be opened"),
    })
  }, [])

  function retry() {
    setSource({ status: "loading" })
    setPageSizes(null)
    setAttempt((value) => value + 1)
  }

  /* ---------------------------- zoom & paging ---------------------------- */

  function rememberAnchor() {
    const element = scrollRef.current
    if (element) anchorRef.current = captureAnchor(element, layout)
  }

  function changeZoom(next: ZoomMode) {
    rememberAnchor()
    setZoom(next)
  }

  const nextZoomIn = ZOOM_STEPS.find((step) => step > scale + 0.001)
  const nextZoomOut = [...ZOOM_STEPS]
    .reverse()
    .find((step) => step < scale - 0.001)

  function goToPage(index: number) {
    const element = scrollRef.current
    const entry = layout?.pages[index]
    if (!element || !entry) return
    element.scrollTo({
      top: entry.top - CANVAS_PADDING / 2,
      behavior: "smooth",
    })
  }

  /* ------------------------------ dragging ------------------------------- */

  function applyDrag(clientX: number, clientY: number) {
    const session = sessionRef.current
    if (!session) return
    session.lastX = clientX
    session.lastY = clientY
    if (!session.started) {
      if (
        Math.hypot(clientX - session.startX, clientY - session.startY) <
        DRAG_THRESHOLD_PX
      )
        return
      session.started = true
    }
    const next = computeDrag(session, pageElements.current, clientX, clientY)
    session.preview = next
    setDrag({
      field: next,
      cursor:
        session.kind === "resize" ? RESIZE_CURSORS[session.handle] : "grabbing",
    })
  }

  function stepAutoScroll() {
    const autoScroll = autoScrollRef.current
    autoScroll.frame = 0
    const element = scrollRef.current
    if (!element || !sessionRef.current || autoScroll.speed === 0) return
    // The resulting scroll event re-runs applyDrag, keeping the field under the pointer.
    element.scrollTop += autoScroll.speed
    autoScroll.frame = requestAnimationFrame(stepAutoScroll)
  }

  function updateAutoScroll(clientY: number) {
    const element = scrollRef.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    let distance = 0
    if (clientY < rect.top + AUTOSCROLL_ZONE_PX)
      distance = clientY - (rect.top + AUTOSCROLL_ZONE_PX)
    else if (clientY > rect.bottom - AUTOSCROLL_ZONE_PX)
      distance = clientY - (rect.bottom - AUTOSCROLL_ZONE_PX)
    const autoScroll = autoScrollRef.current
    autoScroll.speed = Math.round(
      clamp(distance / 2.5, -AUTOSCROLL_MAX_SPEED, AUTOSCROLL_MAX_SPEED)
    )
    if (autoScroll.speed !== 0 && autoScroll.frame === 0) {
      autoScroll.frame = requestAnimationFrame(stepAutoScroll)
    }
  }

  function stopAutoScroll() {
    const autoScroll = autoScrollRef.current
    cancelAnimationFrame(autoScroll.frame)
    autoScroll.frame = 0
    autoScroll.speed = 0
  }

  function finishDrag(commit: boolean) {
    const session = sessionRef.current
    if (!session) return
    sessionRef.current = null
    stopAutoScroll()
    const element = scrollRef.current
    if (element?.hasPointerCapture(session.pointerId))
      element.releasePointerCapture(session.pointerId)
    if (commit && session.started) onMoveField(session.preview)
    setDrag(null)
  }

  // A drag whose pointerup never arrives (the window lost focus mid-drag)
  // must not follow the cursor until the next click commits it.
  const cancelDrag = useEffectEvent(() => finishDrag(false))
  const cancelDragOnEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || !sessionRef.current) return
    // Handled here so the editor's own Escape (deselect) doesn't also run.
    event.preventDefault()
    finishDrag(false)
  })

  useEffect(() => {
    const onBlur = () => cancelDrag()
    const onKeyDown = (event: KeyboardEvent) => cancelDragOnEscape(event)
    window.addEventListener("blur", onBlur)
    window.addEventListener("keydown", onKeyDown, true)
    return () => {
      window.removeEventListener("blur", onBlur)
      window.removeEventListener("keydown", onKeyDown, true)
    }
  }, [])

  const startSession = useCallback(
    (
      pointerId: number,
      page: number,
      create: (rect: DOMRect) => DragSession
    ) => {
      const element = scrollRef.current
      const rect = pageRect(pageElements.current, page)
      if (!element || !rect || sessionRef.current) return
      sessionRef.current = create(rect)
      // Capture on the scroller, which never unmounts, so a field can move
      // between pages (and re-mount) without losing the pointer.
      element.setPointerCapture(pointerId)
    },
    []
  )

  const handleFieldPointerDown = useCallback(
    (field: NdaField, event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return
      event.stopPropagation()
      if (event.pointerType === "mouse") event.preventDefault()
      event.currentTarget.focus({ preventScroll: true })
      onSelectField(field.id)
      const { clientX, clientY, pointerId } = event
      startSession(pointerId, field.page, (rect) => ({
        kind: "move",
        pointerId,
        field,
        preview: field,
        startX: clientX,
        startY: clientY,
        lastX: clientX,
        lastY: clientY,
        started: false,
        page: field.page,
        grabX: clientX - (rect.left + field.x * rect.width),
        grabY: clientY - (rect.top + field.y * rect.height),
        widthPx: field.width * rect.width,
        heightPx: field.height * rect.height,
      }))
    },
    [onSelectField, startSession]
  )

  const handleResizePointerDown = useCallback(
    (
      field: NdaField,
      handle: ResizeHandle,
      event: ReactPointerEvent<HTMLElement>
    ) => {
      if (event.button !== 0) return
      event.preventDefault()
      onSelectField(field.id)
      const { clientX, clientY, pointerId } = event
      startSession(pointerId, field.page, (rect) => ({
        kind: "resize",
        pointerId,
        field,
        preview: field,
        handle,
        startX: clientX,
        startY: clientY,
        lastX: clientX,
        lastY: clientY,
        started: false,
        originX: rect.width ? (clientX - rect.left) / rect.width : 0,
        originY: rect.height ? (clientY - rect.top) / rect.height : 0,
      }))
    },
    [onSelectField, startSession]
  )

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const session = sessionRef.current
    if (session) {
      if (event.pointerId !== session.pointerId) return
      if (event.pointerType !== "touch" && event.buttons === 0) {
        // The button was released somewhere we never heard about.
        finishDrag(false)
        return
      }
      applyDrag(event.clientX, event.clientY)
      if (session.started) updateAutoScroll(event.clientY)
      return
    }
    if (!placingType || event.pointerType === "touch") return
    const point = pageAtPoint(event.clientX, event.clientY)
    setHover((current) => {
      if (!point) return null
      if (
        current &&
        current.page === point.page &&
        current.x === point.x &&
        current.y === point.y
      )
        return current
      return { page: point.page, x: point.x, y: point.y }
    })
  }

  function handleCanvasPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (placingType || event.button !== 0) return
    const target = event.target as Element
    // Ignore clicks on the scrollbar itself.
    if (
      target === event.currentTarget &&
      event.nativeEvent.offsetX > event.currentTarget.clientWidth
    )
      return
    if (target.closest(NDA_FIELD_SELECTOR)) return
    onSelectField(null)
  }

  function handleScroll(event: UIEvent<HTMLDivElement>) {
    const element = event.currentTarget
    setScrollTop(
      Math.round(element.scrollTop / SCROLL_QUANTUM_PX) * SCROLL_QUANTUM_PX
    )
    anchorRef.current = captureAnchor(element, layout)
    const session = sessionRef.current
    if (session?.started) applyDrag(session.lastX, session.lastY)
  }

  const handlePageClick = useCallback(
    (page: number, event: ReactMouseEvent<HTMLDivElement>) => {
      if (!placingType) return
      const rect = event.currentTarget.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return
      onPlaceField(
        placingType,
        page,
        clamp((event.clientX - rect.left) / rect.width, 0, 1),
        clamp((event.clientY - rect.top) / rect.height, 0, 1)
      )
      setHover(null)
    },
    [placingType, onPlaceField]
  )

  const registerPage = useCallback(
    (index: number, element: HTMLElement | null) => {
      if (element) pageElements.current.set(index, element)
      else pageElements.current.delete(index)
    },
    []
  )

  const ghostBox =
    placingType && hover ? placementBox(placingType, hover.x, hover.y) : null

  /* ------------------------------- render -------------------------------- */

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background px-3">
        <div className="flex items-center gap-1">
          <CanvasButton
            label="Previous page"
            disabled={!layout || currentPage <= 0}
            onClick={() => goToPage(currentPage - 1)}
          >
            <ChevronUpIcon />
          </CanvasButton>
          <span className="min-w-24 text-center text-xs text-muted-foreground tabular-nums">
            {pageCount > 0
              ? `Page ${currentPage + 1} of ${pageCount}`
              : "Loading pages"}
          </span>
          <CanvasButton
            label="Next page"
            disabled={!layout || currentPage >= pageCount - 1}
            onClick={() => goToPage(currentPage + 1)}
          >
            <ChevronDownIcon />
          </CanvasButton>
        </div>

        <div className="flex items-center gap-1">
          <CanvasButton
            label="Zoom out"
            disabled={!layout || nextZoomOut === undefined}
            onClick={() => nextZoomOut && changeZoom(nextZoomOut)}
          >
            <ZoomOutIcon />
          </CanvasButton>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                disabled={!layout}
                onClick={() => changeZoom(1)}
                className="h-7 min-w-12 rounded-md px-1.5 text-xs text-muted-foreground tabular-nums transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
                aria-label="Reset zoom to 100%"
              >
                {pageWidth ? `${Math.round(scale * 100)}%` : "–"}
              </button>
            </TooltipTrigger>
            <TooltipContent>Reset to 100%</TooltipContent>
          </Tooltip>
          <CanvasButton
            label="Zoom in"
            disabled={!layout || nextZoomIn === undefined}
            onClick={() => nextZoomIn && changeZoom(nextZoomIn)}
          >
            <ZoomInIcon />
          </CanvasButton>
          <div className="mx-1 h-4 w-px bg-border" />
          <CanvasButton
            label="Fit to width"
            disabled={!layout}
            pressed={zoom === "fit"}
            onClick={() => changeZoom("fit")}
          >
            <MoveHorizontalIcon />
          </CanvasButton>
        </div>
      </div>

      <div
        ref={scrollRef}
        data-nda-scroller=""
        data-nda-canvas=""
        tabIndex={-1}
        className={cn(
          "relative min-h-0 flex-1 overflow-auto bg-muted/60 outline-none select-none dark:bg-muted/30",
          // Keep the drag cursor while passing over other fields.
          drag && "[&_*]:cursor-[inherit]!"
        )}
        style={drag ? { cursor: drag.cursor } : undefined}
        onScroll={handleScroll}
        onPointerDownCapture={(event) => {
          // The same pointer can't go down twice: the old drag lost its pointerup.
          if (event.pointerId === sessionRef.current?.pointerId)
            finishDrag(false)
        }}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) =>
          event.pointerId === sessionRef.current?.pointerId && finishDrag(true)
        }
        onPointerCancel={(event) =>
          event.pointerId === sessionRef.current?.pointerId && finishDrag(false)
        }
        onLostPointerCapture={(event) => {
          // Touch pointers are implicitly captured by the field first; that
          // capture moving to the scroller bubbles up here and must not end the drag.
          if (
            event.target === event.currentTarget &&
            event.pointerId === sessionRef.current?.pointerId
          ) {
            finishDrag(true)
          }
        }}
        onPointerLeave={() => setHover(null)}
      >
        {source.status === "error" ? (
          <div className="flex h-full items-center justify-center">
            <ErrorState message={source.message} onRetry={retry} />
          </div>
        ) : source.status === "loading" ? (
          <CanvasLoading />
        ) : (
          <Document
            key={attempt}
            file={source.blob}
            onLoadSuccess={handleLoadSuccess}
            onLoadError={handleLoadError}
            loading={<CanvasLoading />}
            error={null}
            className="flex w-max min-w-full flex-col items-center gap-6 p-6"
          >
            {layout && pageSizes ? (
              layout.pages.map((entry, index) => {
                const pageFields = fieldsByPage.get(index)
                const preview =
                  drag && drag.field.page === index ? drag.field : null
                return (
                  <PageSlot
                    key={index}
                    index={index}
                    width={pageWidth}
                    height={entry.height}
                    renderCanvas={
                      entry.top + entry.height >= renderTop &&
                      entry.top <= renderBottom
                    }
                    devicePixelRatio={canvasPixelRatio(pageWidth, entry.height)}
                    locked={index >= fieldPageLimit}
                    fields={pageFields}
                    preview={preview}
                    draggingId={drag?.field.id ?? null}
                    selectedFieldId={selectedFieldId}
                    placing={placingType !== null}
                    ghostType={placingType}
                    ghostBox={hover?.page === index ? ghostBox : null}
                    ghostColor={placingColor}
                    ghostSignerName={placingSignerName}
                    signerColors={signerColors}
                    signerNames={signerNames}
                    onRegister={registerPage}
                    onPageClick={handlePageClick}
                    onFieldPointerDown={handleFieldPointerDown}
                    onResizePointerDown={handleResizePointerDown}
                    onSelectField={onSelectField}
                    onDuplicateField={onDuplicateField}
                    onRemoveField={onRemoveField}
                  />
                )
              })
            ) : (
              <CanvasLoading />
            )}
          </Document>
        )}
      </div>
    </div>
  )
}

function CanvasLoading() {
  return (
    <div className="flex h-full min-h-64 w-full items-center justify-center gap-2 text-sm text-muted-foreground">
      <Spinner className="size-4" />
      Loading document...
    </div>
  )
}

function CanvasButton({
  label,
  disabled,
  pressed,
  onClick,
  children,
}: {
  label: string
  disabled?: boolean
  pressed?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className={cn(
            "size-7 text-muted-foreground",
            pressed && "bg-muted text-foreground"
          )}
          disabled={disabled}
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

interface PageSlotProps {
  index: number
  width: number
  height: number
  renderCanvas: boolean
  devicePixelRatio: number
  /** Past the server's page count: shown, but fields can't be placed or dragged here. */
  locked: boolean
  fields: NdaField[] | undefined
  /** The field being dragged, when it currently sits on this page. */
  preview: NdaField | null
  draggingId: string | null
  selectedFieldId: string | null
  placing: boolean
  ghostType: NdaFieldType | null
  ghostBox: FieldBox | null
  ghostColor: string
  ghostSignerName: string
  signerColors: ReadonlyMap<string, string>
  signerNames: ReadonlyMap<string, string>
  onRegister: (index: number, element: HTMLElement | null) => void
  onPageClick: (index: number, event: ReactMouseEvent<HTMLDivElement>) => void
  onFieldPointerDown: (
    field: NdaField,
    event: ReactPointerEvent<HTMLElement>
  ) => void
  onResizePointerDown: (
    field: NdaField,
    handle: ResizeHandle,
    event: ReactPointerEvent<HTMLElement>
  ) => void
  onSelectField: (id: string | null) => void
  onDuplicateField: (id: string) => void
  onRemoveField: (id: string) => void
}

/**
 * One page: a wrapper exactly the size of the rendered page, the pdf.js
 * canvas (only near the viewport) and the field overlay on top. Memoized so
 * a drag only re-renders the pages it touches.
 */
const PageSlot = memo(function PageSlot({
  index,
  width,
  height,
  renderCanvas,
  devicePixelRatio,
  locked,
  fields,
  preview,
  draggingId,
  selectedFieldId,
  placing,
  ghostType,
  ghostBox,
  ghostColor,
  ghostSignerName,
  signerColors,
  signerNames,
  onRegister,
  onPageClick,
  onFieldPointerDown,
  onResizePointerDown,
  onSelectField,
  onDuplicateField,
  onRemoveField,
}: PageSlotProps) {
  const register = useCallback(
    (element: HTMLDivElement | null) => onRegister(index, element),
    [index, onRegister]
  )

  function renderField(field: NdaField, dragging: boolean) {
    return (
      <NdaFieldBox
        key={field.id}
        field={field}
        color={signerColors.get(field.signerId) ?? "#64748b"}
        signerName={signerNames.get(field.signerId) ?? "Unassigned"}
        selected={field.id === selectedFieldId}
        dragging={dragging}
        pageWidthPx={width}
        pageHeightPx={height}
        onPointerDown={onFieldPointerDown}
        onResizePointerDown={onResizePointerDown}
        onSelect={onSelectField}
        onDuplicate={onDuplicateField}
        onRemove={onRemoveField}
      />
    )
  }

  const previewIsLocal =
    preview !== null &&
    (fields?.some((field) => field.id === preview.id) ?? false)

  // A locked page is left out of the page registry and the data-nda-page
  // lookups, so clicks, palette drops and drags never target it.
  return (
    <div
      ref={locked ? undefined : register}
      data-nda-page={locked ? undefined : index}
      data-nda-page-locked={locked ? index : undefined}
      aria-label={`Page ${index + 1}`}
      role="group"
      className={cn(
        "relative shrink-0 bg-white shadow-sm ring-1 ring-black/10",
        placing && (locked ? "cursor-not-allowed" : "cursor-crosshair")
      )}
      style={{ width, height }}
      onClick={locked ? undefined : (event) => onPageClick(index, event)}
    >
      {renderCanvas ? (
        <Page
          pageIndex={index}
          width={width}
          devicePixelRatio={devicePixelRatio}
          renderTextLayer={false}
          renderAnnotationLayer={false}
          loading={null}
          error={
            <div className="flex size-full items-center justify-center text-xs text-neutral-500">
              This page could not be displayed
            </div>
          }
          className="size-full overflow-hidden [&_canvas]:block [&_canvas]:h-full! [&_canvas]:w-full!"
        />
      ) : null}

      <div className={cn("absolute inset-0", placing && "pointer-events-none")}>
        {fields?.map((field) => {
          if (field.id !== draggingId) return renderField(field, false)
          // Same-page drags render in place (same key) so the element is not re-mounted.
          return preview && preview.id === field.id
            ? renderField(preview, true)
            : null
        })}
        {preview && !previewIsLocal ? renderField(preview, true) : null}
        {ghostBox && ghostType ? (
          <NdaFieldGhost
            box={ghostBox}
            type={ghostType}
            color={ghostColor}
            signerName={ghostSignerName}
          />
        ) : null}
      </div>

      {locked ? (
        <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center px-3">
          <span className="rounded-full border bg-popover px-2.5 py-1 text-xs text-muted-foreground shadow-sm">
            Fields can&apos;t be placed on this page
          </span>
        </div>
      ) : null}

      <span className="pointer-events-none absolute top-full right-0 mt-1 text-[11px] text-muted-foreground tabular-nums">
        {index + 1}
      </span>
    </div>
  )
})
