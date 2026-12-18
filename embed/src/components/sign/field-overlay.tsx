import type { ReactNode } from "react"
import { CalendarIcon, CheckIcon, PenLineIcon } from "lucide-react"

import type { SigningField } from "@/lib/sign-api"

import { fieldValue, isFieldComplete, markKind, type SigningDraft } from "./draft"
import { fieldLabel, fieldPrompt, isMarkField, needsAction } from "./format"

interface PageFieldsProps {
  fields: SigningField[]
  draft: SigningDraft
  today: string
  highlightId: string | null
  onActivate: (field: SigningField) => void
}

/** This signer's fields on one page, positioned in fractions of the page box. */
export function PageFields({ fields, draft, today, highlightId, onActivate }: PageFieldsProps) {
  if (fields.length === 0) return null
  return (
    <div className="pointer-events-none absolute inset-0 z-10">
      {fields.map((field) => (
        <FieldBox
          key={field.id}
          field={field}
          draft={draft}
          today={today}
          highlighted={highlightId === field.id}
          onActivate={onActivate}
        />
      ))}
    </div>
  )
}

interface FieldBoxProps {
  field: SigningField
  draft: SigningDraft
  today: string
  highlighted: boolean
  onActivate: (field: SigningField) => void
}

function FieldBox({ field, draft, today, highlighted, onActivate }: FieldBoxProps) {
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
    ariaLabel = value ? `${label}, ${status}, ${page}: ${value}. Select to edit.` : `${label}, ${status}, ${page}, empty. Select to fill in.`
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
    content = <span className="sign-field__text">{value}</span>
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
      onClick={() => onActivate(field)}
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
