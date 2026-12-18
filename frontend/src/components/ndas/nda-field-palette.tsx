import {
  createElement,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { createPortal } from "react-dom"

import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { NdaSignerDot } from "@/components/ndas/nda-badges"
import {
  NDA_FIELD_META,
  NDA_FIELD_TYPES,
  ndaSignerColor,
  type NdaFieldType,
} from "@/lib/ndas"
import { cn } from "@/lib/utils"

import { NdaFieldContent } from "./nda-field-box"
import {
  NDA_FIELD_ICONS,
  pageAtPoint,
  placementBox,
  signerLabel,
  withAlpha,
  type DraftSigner,
} from "./nda-prepare-utils"

const DRAG_START_PX = 5
/** A click that ends a drag must not also arm placing mode. */
const CLICK_SUPPRESS_MS = 400

interface PaletteDrag {
  type: NdaFieldType
  pointerId: number
  startX: number
  startY: number
  dragging: boolean
}

type PaletteGhost =
  | {
      type: NdaFieldType
      onPage: true
      left: number
      top: number
      width: number
      height: number
    }
  | { type: NdaFieldType; onPage: false; left: number; top: number }

function ghostAt(
  type: NdaFieldType,
  clientX: number,
  clientY: number
): PaletteGhost {
  const hit = pageAtPoint(clientX, clientY)
  if (!hit)
    return { type, onPage: false, left: clientX + 12, top: clientY + 12 }
  const box = placementBox(type, hit.x, hit.y)
  return {
    type,
    onPage: true,
    left: hit.rect.left + box.x * hit.rect.width,
    top: hit.rect.top + box.y * hit.rect.height,
    width: box.width * hit.rect.width,
    height: box.height * hit.rect.height,
  }
}

export interface NdaFieldPaletteProps {
  signers: DraftSigner[]
  activeSignerId: string | null
  placingType: NdaFieldType | null
  /** Drag-to-place needs the canvas next to the palette, so the mobile sheet turns it off. */
  allowDrag: boolean
  onActivateSigner: (id: string) => void
  onArm: (type: NdaFieldType | null) => void
  onPlaceAt: (
    type: NdaFieldType,
    page: number,
    centerX: number,
    centerY: number
  ) => void
  /** Keyboard activation: drop the field in the middle of the page in view. */
  onQuickPlace: (type: NdaFieldType) => void
}

export function NdaFieldPalette({
  signers,
  activeSignerId,
  placingType,
  allowDrag,
  onActivateSigner,
  onArm,
  onPlaceAt,
  onQuickPlace,
}: NdaFieldPaletteProps) {
  const headingId = useId()
  const signerSelectId = useId()
  const [ghost, setGhost] = useState<PaletteGhost | null>(null)
  const dragRef = useRef<PaletteDrag | null>(null)
  const suppressClickUntil = useRef(0)

  const activeIndex = signers.findIndex(
    (signer) => signer.id === activeSignerId
  )
  const activeSigner = activeIndex >= 0 ? signers[activeIndex] : null
  const color = activeIndex >= 0 ? ndaSignerColor(activeIndex) : "#64748b"
  const disabled = activeSigner === null

  function handlePointerDown(
    type: NdaFieldType,
    event: ReactPointerEvent<HTMLButtonElement>
  ) {
    if (
      !allowDrag ||
      disabled ||
      event.button !== 0 ||
      event.pointerType === "touch"
    )
      return
    suppressClickUntil.current = 0
    dragRef.current = {
      type,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (event.buttons === 0) {
      // The button was released somewhere we never heard about.
      cancelDrag()
      return
    }
    if (!drag.dragging) {
      if (
        Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <
        DRAG_START_PX
      )
        return
      drag.dragging = true
    }
    setGhost(ghostAt(drag.type, event.clientX, event.clientY))
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    if (!drag.dragging) return
    suppressClickUntil.current = event.timeStamp + CLICK_SUPPRESS_MS
    setGhost(null)
    const hit = pageAtPoint(event.clientX, event.clientY)
    if (hit) onPlaceAt(drag.type, hit.page, hit.x, hit.y)
  }

  function cancelDrag() {
    dragRef.current = null
    setGhost(null)
  }

  const cancelDragOnBlur = useEffectEvent(() => cancelDrag())
  const cancelDragOnEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || !dragRef.current) return
    // Handled here so the editor's own Escape doesn't also run, and the
    // click that follows the button's release doesn't arm placing.
    event.preventDefault()
    suppressClickUntil.current = Number.POSITIVE_INFINITY
    cancelDrag()
  })

  useEffect(() => {
    const onBlur = () => cancelDragOnBlur()
    const onKeyDown = (event: KeyboardEvent) => cancelDragOnEscape(event)
    window.addEventListener("blur", onBlur)
    window.addEventListener("keydown", onKeyDown, true)
    return () => {
      window.removeEventListener("blur", onBlur)
      window.removeEventListener("keydown", onKeyDown, true)
    }
  }, [])

  function handleClick(
    type: NdaFieldType,
    event: ReactMouseEvent<HTMLButtonElement>
  ) {
    if (event.detail === 0) {
      onQuickPlace(type)
      return
    }
    if (event.timeStamp < suppressClickUntil.current) return
    onArm(placingType === type ? null : type)
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 p-4">
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-sm font-semibold">
          Fields
        </h2>
        <p className="text-xs text-muted-foreground">
          {disabled
            ? "Add a signer first. Every field belongs to a signer."
            : allowDrag
              ? "Pick a field, then click on the document to place it, or drag it onto a page."
              : "Pick a field, then tap on the document to place it."}
        </p>
      </div>

      {signers.length > 0 ? (
        <div className="grid gap-1.5">
          <Label
            htmlFor={signerSelectId}
            className="text-xs text-muted-foreground"
          >
            New fields go to
          </Label>
          <Select
            value={activeSigner?.id ?? ""}
            onValueChange={onActivateSigner}
          >
            <SelectTrigger id={signerSelectId} size="sm" className="w-full">
              <SelectValue placeholder="Choose a signer" />
            </SelectTrigger>
            <SelectContent>
              {signers.map((signer, index) => (
                <SelectItem key={signer.id} value={signer.id}>
                  <NdaSignerDot index={index} />
                  {signerLabel(signer, index)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        {NDA_FIELD_TYPES.map((type) => {
          const armed = placingType === type
          const dragged = ghost?.type === type
          return (
            <button
              key={type}
              type="button"
              disabled={disabled}
              aria-pressed={armed}
              className={cn(
                "flex min-w-0 touch-manipulation items-center gap-2 rounded-md border bg-background px-2 py-1.5 text-left text-[13px] font-medium transition-colors outline-none select-none",
                "hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                allowDrag && !disabled && "cursor-grab",
                dragged && "cursor-grabbing"
              )}
              style={
                armed
                  ? {
                      borderColor: color,
                      backgroundColor: withAlpha(color, 0.1),
                      color,
                    }
                  : undefined
              }
              onPointerDown={(event) => handlePointerDown(type, event)}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={cancelDrag}
              onLostPointerCapture={(event) =>
                event.target === event.currentTarget && cancelDrag()
              }
              onClick={(event) => handleClick(type, event)}
            >
              <span
                className="flex size-6 shrink-0 items-center justify-center rounded-sm"
                style={{ backgroundColor: withAlpha(color, 0.12), color }}
              >
                {createElement(NDA_FIELD_ICONS[type], {
                  className: "size-3.5",
                  "aria-hidden": true,
                })}
              </span>
              <span className="truncate">{NDA_FIELD_META[type].label}</span>
            </button>
          )
        })}
      </div>

      {ghost
        ? createPortal(
            ghost.onPage ? (
              <div
                aria-hidden
                className="pointer-events-none fixed z-[60] rounded-[3px] border-[1.5px] border-dashed shadow-md"
                style={{
                  left: ghost.left,
                  top: ghost.top,
                  width: ghost.width,
                  height: ghost.height,
                  borderColor: color,
                  backgroundColor: withAlpha(color, 0.16),
                  color,
                }}
              >
                <NdaFieldContent
                  type={ghost.type}
                  label={NDA_FIELD_META[ghost.type].label}
                  signerName={
                    activeSigner && activeIndex >= 0
                      ? signerLabel(activeSigner, activeIndex)
                      : undefined
                  }
                />
              </div>
            ) : (
              <div
                aria-hidden
                className="pointer-events-none fixed z-[60] flex items-center gap-1.5 rounded-md border bg-popover px-2 py-1 text-xs font-medium text-popover-foreground shadow-md"
                style={{ left: ghost.left, top: ghost.top }}
              >
                {createElement(NDA_FIELD_ICONS[ghost.type], {
                  className: "size-3.5",
                  style: { color },
                  "aria-hidden": true,
                })}
                {NDA_FIELD_META[ghost.type].label}
              </div>
            ),
            document.body
          )
        : null}
    </section>
  )
}
