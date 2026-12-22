import {
  createElement,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { CopyIcon, Trash2Icon } from "lucide-react"

import type { NdaField, NdaFieldType } from "@/lib/ndas"
import { cn } from "@/lib/utils"

import {
  NDA_FIELD_ICONS,
  RESIZE_CURSORS,
  RESIZE_HANDLES,
  boxStyle,
  fieldLabel,
  withAlpha,
  type FieldBox,
  type ResizeHandle,
} from "./nda-prepare-utils"

/** Edge handles are hidden on boxes smaller than this (px) so corners stay grabbable. */
const SIDE_HANDLE_MIN_PX = 40
/** Below this distance from the page top (px) the field toolbar flips under the box. */
const TOOLBAR_FLIP_PX = 40

const HANDLE_POSITIONS: Record<ResizeHandle, CSSProperties> = {
  nw: { left: 0, top: 0 },
  n: { left: "50%", top: 0 },
  ne: { left: "100%", top: 0 },
  e: { left: "100%", top: "50%" },
  se: { left: "100%", top: "100%" },
  s: { left: "50%", top: "100%" },
  sw: { left: 0, top: "100%" },
  w: { left: 0, top: "50%" },
}

/** Icon, label and signer name, sized from the box height so it reads at any zoom. */
export function NdaFieldContent({
  type,
  label,
  signerName,
}: {
  type: NdaFieldType
  label: string
  signerName?: string
}) {
  return (
    <div
      className="size-full overflow-hidden"
      style={{ containerType: "size" }}
    >
      <div
        className="flex h-full min-w-0 items-center gap-[0.4em] px-[0.5em] leading-none font-medium whitespace-nowrap"
        style={{ fontSize: "clamp(7px, 50cqh, 13px)" }}
      >
        {createElement(NDA_FIELD_ICONS[type], {
          className: "size-[1.1em] shrink-0",
          "aria-hidden": true,
        })}
        <span className="min-w-0 truncate">{label}</span>
        {signerName ? (
          <span className="min-w-0 shrink-3 truncate font-normal opacity-75">
            {signerName}
          </span>
        ) : null}
      </div>
    </div>
  )
}

/** Preview of where a field will land while placing; never interactive. */
export function NdaFieldGhost({
  box,
  type,
  color,
  signerName,
}: {
  box: FieldBox
  type: NdaFieldType
  color: string
  signerName?: string
}) {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute z-30 rounded-[3px] border-[1.5px] border-dashed"
      style={{
        ...boxStyle(box),
        borderColor: color,
        backgroundColor: withAlpha(color, 0.16),
        color,
      }}
    >
      <NdaFieldContent
        type={type}
        label={fieldLabel({ type, label: "" })}
        signerName={signerName}
      />
    </div>
  )
}

export interface NdaFieldBoxProps {
  field: NdaField
  color: string
  signerName: string
  selected: boolean
  dragging: boolean
  pageWidthPx: number
  pageHeightPx: number
  onPointerDown: (
    field: NdaField,
    event: ReactPointerEvent<HTMLElement>
  ) => void
  onResizePointerDown: (
    field: NdaField,
    handle: ResizeHandle,
    event: ReactPointerEvent<HTMLElement>
  ) => void
  onSelect: (id: string) => void
  onDuplicate: (id: string) => void
  onRemove: (id: string) => void
}

export function NdaFieldBox({
  field,
  color,
  signerName,
  selected,
  dragging,
  pageWidthPx,
  pageHeightPx,
  onPointerDown,
  onResizePointerDown,
  onSelect,
  onDuplicate,
  onRemove,
}: NdaFieldBoxProps) {
  const label = fieldLabel(field)
  const widthPx = field.width * pageWidthPx
  const heightPx = field.height * pageHeightPx
  const showControls = selected && !dragging
  const toolbarBelow = field.y * pageHeightPx < TOOLBAR_FLIP_PX

  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`${label} field for ${signerName} on page ${field.page + 1}${field.required ? "" : ", optional"}`}
      data-nda-field={field.id}
      className={cn(
        "absolute touch-none rounded-[3px] border-[1.5px] outline-none select-none",
        dragging ? "z-30 cursor-grabbing shadow-lg" : "cursor-grab",
        selected ? "z-20" : "z-10 hover:z-20 hover:brightness-95",
        !field.required && "border-dashed"
      )}
      style={{
        ...boxStyle(field),
        color,
        borderColor: color,
        backgroundColor: withAlpha(color, selected ? 0.22 : 0.13),
        boxShadow: selected ? `0 0 0 3px ${withAlpha(color, 0.3)}` : undefined,
      }}
      onPointerDown={(event) => onPointerDown(field, event)}
      onFocus={(event) => {
        if (event.target === event.currentTarget) onSelect(field.id)
      }}
    >
      <NdaFieldContent
        type={field.type}
        label={label}
        signerName={signerName}
      />

      {showControls
        ? RESIZE_HANDLES.map((handle) => {
            const isSide = handle.length === 1
            if (
              isSide &&
              (handle === "n" || handle === "s" ? widthPx : heightPx) <
                SIDE_HANDLE_MIN_PX
            ) {
              return null
            }
            return (
              <span
                key={handle}
                aria-hidden
                className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-[2px] border-[1.5px] bg-white shadow-sm before:absolute before:-inset-2 before:content-['']"
                style={{
                  ...HANDLE_POSITIONS[handle],
                  borderColor: color,
                  cursor: RESIZE_CURSORS[handle],
                }}
                onPointerDown={(event) => {
                  event.stopPropagation()
                  onResizePointerDown(field, handle, event)
                }}
              />
            )
          })
        : null}

      {showControls ? (
        <div
          className={cn(
            "absolute right-0 flex items-center gap-0.5 rounded-md border bg-popover p-0.5 text-popover-foreground shadow-md",
            toolbarBelow ? "top-full mt-2" : "bottom-full mb-2"
          )}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            aria-label="Duplicate field"
            title="Duplicate field"
            className="inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            onClick={() => onDuplicate(field.id)}
          >
            <CopyIcon className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="Delete field"
            title="Delete field"
            className="inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            onClick={() => onRemove(field.id)}
          >
            <Trash2Icon className="size-3.5" />
          </button>
        </div>
      ) : null}
    </div>
  )
}
