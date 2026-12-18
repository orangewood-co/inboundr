import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react"
import SignaturePad, { type PointGroup } from "signature_pad"
import { EraserIcon, Undo2Icon } from "lucide-react"

import type { DrawnStrokes } from "./draft"
import { INK_COLOR } from "./signature-render"

interface DrawPadProps {
  /** Width divided by height; kept fixed so strokes can be rescaled uniformly. */
  aspect: number
  initial: DrawnStrokes | null
  onChange: (strokes: DrawnStrokes | null) => void
  label: string
  placeholder: string
  /** Replaces the usage note under the pad, for example when the drawing is too small. */
  hint?: ReactNode
}

function copyGroups(groups: PointGroup[]): PointGroup[] {
  // signature_pad keeps appending to the arrays it hands out, so snapshot them.
  return groups.map((group) => ({ ...group, points: group.points.map((point) => ({ ...point })) }))
}

function scaleStrokes(strokes: DrawnStrokes, width: number): PointGroup[] {
  const factor = width / strokes.width
  if (Math.abs(factor - 1) < 0.001) return copyGroups(strokes.groups)
  return strokes.groups.map((group) => ({
    ...group,
    dotSize: group.dotSize * factor,
    minWidth: group.minWidth * factor,
    maxWidth: group.maxWidth * factor,
    points: group.points.map((point) => ({ ...point, x: point.x * factor, y: point.y * factor })),
  }))
}

export function DrawPad({ aspect, initial, onChange, label, placeholder, hint }: DrawPadProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const padRef = useRef<SignaturePad | null>(null)
  const initialRef = useRef(initial)
  const onChangeRef = useRef(onChange)
  const emitRef = useRef<() => void>(() => undefined)
  const [empty, setEmpty] = useState(!initial?.groups.length)

  useEffect(() => {
    onChangeRef.current = onChange
  })

  useEffect(() => {
    const container = containerRef.current
    const canvas = canvasRef.current
    if (!container || !canvas) return

    const pad = new SignaturePad(canvas, {
      penColor: INK_COLOR,
      backgroundColor: "rgba(0,0,0,0)",
      minWidth: 0.9,
      maxWidth: 2.8,
      velocityFilterWeight: 0.6,
    })
    padRef.current = pad
    let size = { width: 0, ratio: 0 }
    let pending: DrawnStrokes | null = initialRef.current

    const emit = () => {
      const groups = copyGroups(pad.toData())
      setEmpty(groups.length === 0)
      onChangeRef.current(groups.length ? { groups, width: size.width } : null)
    }
    emitRef.current = emit

    // Resizing a canvas wipes it, so strokes are captured first and redrawn
    // scaled to the new width. The fixed aspect ratio keeps that distortion-free.
    // Layout sizes, not getBoundingClientRect: the dialog's entrance animation
    // scales it, and a canvas sized mid-animation would draw off the pointer.
    const layout = () => {
      const width = container.clientWidth
      const height = container.clientHeight
      const ratio = Math.max(window.devicePixelRatio || 1, 1)
      if (width < 1 || height < 1) return
      if (width === size.width && ratio === size.ratio) return
      const previous = pending ?? (size.width ? { groups: copyGroups(pad.toData()), width: size.width } : null)
      pending = null
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      canvas.getContext("2d")?.scale(ratio, ratio)
      size = { width, ratio }
      pad.clear()
      if (previous?.groups.length) pad.fromData(scaleStrokes(previous, width))
    }

    layout()
    const observer = new ResizeObserver(layout)
    observer.observe(container)
    // Catches devicePixelRatio changes (browser zoom, moving between screens).
    window.addEventListener("resize", layout)
    pad.addEventListener("endStroke", emit)

    return () => {
      observer.disconnect()
      window.removeEventListener("resize", layout)
      pad.removeEventListener("endStroke", emit)
      pad.off()
      padRef.current = null
      emitRef.current = () => undefined
    }
  }, [])

  function undo() {
    const pad = padRef.current
    if (!pad) return
    const groups = copyGroups(pad.toData())
    groups.pop()
    pad.fromData(groups)
    emitRef.current()
  }

  function clear() {
    padRef.current?.clear()
    emitRef.current()
  }

  return (
    <div className="grid gap-2">
      <div
        ref={containerRef}
        className="sign-pad relative mx-auto w-full overflow-hidden rounded-2xl border border-stone-200 bg-stone-50/70 shadow-[inset_0_1px_2px_rgb(28_25_23/0.04)]"
        style={{ aspectRatio: String(aspect), "--sign-pad-aspect": String(aspect) } as CSSProperties}
      >
        <div aria-hidden className="pointer-events-none absolute inset-x-[8%] bottom-[24%] flex items-end gap-2">
          <span className="pb-0.5 text-lg leading-none font-light text-stone-300">×</span>
          <span className="mb-1 h-px flex-1 bg-stone-300" />
        </div>
        {empty ? (
          <p
            aria-hidden
            className="pointer-events-none absolute inset-0 flex items-center justify-center pb-[12%] text-sm font-medium text-stone-400"
          >
            {placeholder}
          </p>
        ) : null}
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={empty ? `${label}, empty` : `${label}, drawn`}
          className="sign-pad-canvas absolute inset-0 size-full cursor-crosshair"
        />
      </div>
      <div className="flex items-center justify-between gap-2">
        <p aria-live="polite" className="text-xs text-stone-500">
          {hint ?? "Use your finger, stylus or mouse."}
        </p>
        <div className="flex gap-1">
          <button
            type="button"
            onClick={undo}
            disabled={empty}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-stone-600 outline-none hover:bg-stone-100 focus-visible:ring-4 focus-visible:ring-stone-900/10 disabled:text-stone-300 pointer-coarse:min-h-11"
          >
            <Undo2Icon aria-hidden className="size-4" />
            Undo
          </button>
          <button
            type="button"
            onClick={clear}
            disabled={empty}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-stone-600 outline-none hover:bg-stone-100 focus-visible:ring-4 focus-visible:ring-stone-900/10 disabled:text-stone-300 pointer-coarse:min-h-11"
          >
            <EraserIcon aria-hidden className="size-4" />
            Clear
          </button>
        </div>
      </div>
    </div>
  )
}
