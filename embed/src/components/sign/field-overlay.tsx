import type { MouseEvent, ReactNode } from "react"
import { CalendarIcon, CheckIcon, PenLineIcon } from "lucide-react"

import type { SigningField } from "@/lib/sign-api"

import { fieldValue, isFieldComplete, isFieldUnprintable, markKind, type SigningDraft } from "./draft"
import { fitStampText, useStampFont } from "./fit-text"
import { fieldLabel, fieldPrompt, isMarkField, needsAction } from "./format"
import type { PageSize } from "./pdf-pages"

interface PageFieldsProps {
  fields: SigningField[]
  /** The page in PDF points. */
  pageSize: PageSize
  draft: SigningDraft
  today: string
  highlightId: string | null
  onActivate: (field: SigningField) => void
}

/** This signer's fields on one page, positioned in fractions of the page box. */
export function PageFields({ fields, pageSize, draft, today, highlightId, onActivate }: PageFieldsProps) {
  if (fields.length === 0) return null
  return (
    <div className="pointer-events-none absolute inset-0 z-10">
      {fields.map((field) => (
        <FieldBox
          key={field.id}
          field={field}
          pageFields={fields}
          pageSize={pageSize}
          draft={draft}
          today={today}
          highlighted={highlightId === field.id}
          onActivate={onActivate}
        />
      ))}
    </div>
  )
}

/** How far a point is from a box, zero when it is inside. */
function distanceToBox(box: DOMRect, x: number, y: number): number {
  const dx = Math.max(box.left - x, 0, x - box.right)
  const dy = Math.max(box.top - y, 0, y - box.bottom)
  return Math.hypot(dx, dy)
}

/**
 * On touch screens every field's tap target is padded out to 44px (sign.css),
 * so on closely stacked lines one field's padding covers part of the next.
 * A tap belongs to the field it landed on, or failing that the nearest one,
 * whichever field's padding happened to receive it.
 */
function tappedField(event: MouseEvent<HTMLButtonElement>, field: SigningField, pageFields: SigningField[]): SigningField {
  // Keyboard activation has no position.
  if (event.detail === 0) return field
  const { clientX, clientY } = event
  let nearest = field
  let nearestDistance = distanceToBox(event.currentTarget.getBoundingClientRect(), clientX, clientY)
  if (nearestDistance === 0) return field
  const boxes = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>("[data-field-id]") ?? []
  for (const box of boxes) {
    const distance = distanceToBox(box.getBoundingClientRect(), clientX, clientY)
    if (distance >= nearestDistance) continue
    const candidate = pageFields.find((other) => other.id === box.dataset.fieldId)
    if (!candidate) continue
    nearest = candidate
    nearestDistance = distance
  }
  return nearest
}

interface FieldBoxProps {
  field: SigningField
  /** Every field on this page, to settle taps that land between two of them. */
  pageFields: SigningField[]
  pageSize: PageSize
  draft: SigningDraft
  today: string
  highlighted: boolean
  onActivate: (field: SigningField) => void
}

function FieldBox({ field, pageFields, pageSize, draft, today, highlighted, onActivate }: FieldBoxProps) {
  const complete = isFieldComplete(field, draft)
  const required = needsAction(field)
  const label = fieldLabel(field)
  const page = `page ${field.page + 1}`
  const isDate = field.type === "date"
  const mark = isMarkField(field) ? draft[markKind(field)] : null
  const value = fieldValue(field, draft).trim()

  let ariaLabel: string
  if (isDate) {
    ariaLabel = `${label}, ${page}: ${today}. Filled in automatically when you finish.`
  } else if (isMarkField(field)) {
    const noun = field.type === "signature" ? "signature" : "initials"
    ariaLabel = complete
      ? `${label}, ${page}, signed. Select to change your ${noun}.`
      : `${label}, required, ${page}. Select to ${field.type === "signature" ? "sign" : "add your initials"}.`
  } else {
    const status = required ? "required" : "optional"
    if (isFieldUnprintable(field, draft)) {
      ariaLabel = `${label}, ${status}, ${page}: ${value}. Uses letters the signed document can't show. Select to change.`
    } else {
      ariaLabel = value ? `${label}, ${status}, ${page}: ${value}. Select to edit.` : `${label}, ${status}, ${page}, empty. Select to fill in.`
    }
  }

  let content: ReactNode
  if (isDate) {
    content = (
      <>
        <CalendarIcon aria-hidden className="sign-field__icon opacity-60" />
        <span className="sign-field__text">{today}</span>
      </>
    )
  } else if (complete && mark) {
    content = <img src={mark.image.dataUrl} alt="" className="sign-field__image" draggable={false} />
  } else if (complete) {
    content = <StampedValue value={value} field={field} pageSize={pageSize} />
  } else {
    content = (
      <>
        {isMarkField(field) ? <PenLineIcon aria-hidden className="sign-field__icon" /> : null}
        <span className="sign-field__text">{fieldPrompt(field)}</span>
        {required ? (
          <span aria-hidden className="sign-field__required">
            *
          </span>
        ) : null}
      </>
    )
  }

  return (
    <button
      type="button"
      data-field-id={field.id}
      data-type={field.type}
      data-state={isDate ? "auto" : complete ? "done" : "todo"}
      data-required={required ? "true" : "false"}
      data-highlight={highlighted ? "true" : undefined}
      aria-label={ariaLabel}
      title={isDate ? "Filled in automatically when you finish" : undefined}
      onClick={(event) => onActivate(tappedField(event, field, pageFields))}
      className="sign-field pointer-events-auto"
      style={{
        left: `${field.x * 100}%`,
        top: `${field.y * 100}%`,
        width: `${field.width * 100}%`,
        height: `${field.height * 100}%`,
      }}
    >
      <span className="sign-field__body">{content}</span>
      {complete && !isDate ? (
        <span aria-hidden className="sign-field__check">
          <CheckIcon strokeWidth={3.5} />
        </span>
      ) : null}
    </button>
  )
}

/** A filled-in value at the size and length the server will stamp it. */
function StampedValue({ value, field, pageSize }: { value: string; field: SigningField; pageSize: PageSize }) {
  useStampFont(value)
  // The field box in points, clamped to the page as the server clamps it.
  const left = Math.min(Math.max(field.x, 0), 1)
  const top = Math.min(Math.max(field.y, 0), 1)
  const width = Math.min(field.width, 1 - left) * pageSize.width
  const height = Math.min(field.height, 1 - top) * pageSize.height
  const fitted = fitStampText(value, width, height)
  // The field body already pads by the server's 2pt.
  return (
    <span className="sign-field__text sign-field__stamp" style={{ fontSize: `calc(${fitted.size}px * var(--page-scale, 1))` }}>
      {fitted.text}
    </span>
  )
}
