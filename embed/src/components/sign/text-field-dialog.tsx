import { type RefObject, useEffect, useRef, useState } from "react"

import { Label } from "@/components/ui/label"
import type { SigningField } from "@/lib/sign-api"

import { fieldLabel, MAX_FIELD_LENGTH, unprintableCharacters } from "./format"
import { Sheet, SheetBody, SheetFooter } from "./sheet"
import { inputClass } from "./styles"
import { SignButton } from "./ui"

const AUTOCOMPLETE: Partial<Record<SigningField["type"], string>> = {
  name: "name",
  company: "organization",
  title: "organization-title",
}

interface TextFieldDialogProps {
  field: SigningField | null
  value: string
  /** Why the server refused this value at Finish; shown until the signer changes it. */
  error?: string | null
  onOpenChange: (open: boolean) => void
  onSave: (value: string) => void
}

export function TextFieldDialog({ field, value, error = null, onOpenChange, onSave }: TextFieldDialogProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [unsaved, setUnsaved] = useState<string | null>(null)
  // Keeps the title in place while the sheet animates out after `field` is cleared.
  const [shown, setShown] = useState<SigningField | null>(field)
  if (field && field !== shown) setShown(field)
  if (!field && unsaved) setUnsaved(null)
  const label = shown ? fieldLabel(shown) : ""

  return (
    <Sheet
      open={Boolean(field)}
      onOpenChange={onOpenChange}
      unsaved={unsaved}
      size="sm"
      initialFocusRef={inputRef}
      title={label}
      description={shown ? `Page ${shown.page + 1} · ${shown.required ? "Required" : "Optional"}` : undefined}
    >
      {shown ? (
        <TextFieldForm
          key={shown.id}
          field={shown}
          label={label}
          value={value}
          serverError={error}
          inputRef={inputRef}
          onUnsavedChange={setUnsaved}
          onCancel={() => onOpenChange(false)}
          onSave={onSave}
        />
      ) : null}
    </Sheet>
  )
}

interface TextFieldFormProps {
  field: SigningField
  label: string
  value: string
  serverError: string | null
  inputRef: RefObject<HTMLInputElement | null>
  onUnsavedChange: (question: string | null) => void
  onCancel: () => void
  onSave: (value: string) => void
}

function TextFieldForm({ field, label, value, serverError, inputRef, onUnsavedChange, onCancel, onSave }: TextFieldFormProps) {
  const [draft, setDraft] = useState(value)
  const inputId = `sign-field-${field.id}`
  const missing = field.required && draft.trim().length === 0
  const unprintable = unprintableCharacters(draft)
  const refusal = serverError && draft === value ? serverError : null

  const changed = draft !== value
  useEffect(() => onUnsavedChange(changed ? "Discard what you typed?" : null), [changed, onUnsavedChange])

  let note: string
  if (unprintable.length > 0) {
    note = `The signed document can't show characters like “${unprintable[0]}”. Please type this in Latin letters (A to Z).`
  } else if (refusal) {
    note = refusal
  } else {
    note = missing ? "This field is required to finish." : "This text will appear on the document."
  }
  const invalid = unprintable.length > 0 || Boolean(refusal)

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        // The server would refuse it at Finish; better to say so here.
        if (unprintable.length > 0) {
          inputRef.current?.focus()
          return
        }
        onSave(draft)
      }}
    >
      <SheetBody className="pb-4">
        <div className="grid gap-1.5">
          <Label htmlFor={inputId}>{label}</Label>
          <input
            ref={inputRef}
            id={inputId}
            value={draft}
            maxLength={MAX_FIELD_LENGTH}
            autoComplete={AUTOCOMPLETE[field.type] ?? "off"}
            enterKeyHint="done"
            aria-required={field.required}
            aria-invalid={invalid || undefined}
            aria-describedby={`${inputId}-hint`}
            onChange={(event) => setDraft(event.target.value)}
            className={`${inputClass} ${invalid ? "border-red-500! focus-visible:border-red-600!" : ""}`}
          />
          <p id={`${inputId}-hint`} aria-live="polite" className="flex justify-between gap-3 text-xs">
            <span className={invalid ? "text-sm leading-snug text-red-700" : "text-stone-500"}>{note}</span>
            {draft.length > MAX_FIELD_LENGTH - 100 ? (
              <span className="text-stone-500 tabular-nums">
                {draft.length}/{MAX_FIELD_LENGTH}
              </span>
            ) : null}
          </p>
        </div>
      </SheetBody>
      <SheetFooter>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <SignButton variant="secondary" onClick={onCancel}>
            Cancel
          </SignButton>
          <SignButton type="submit">Done</SignButton>
        </div>
      </SheetFooter>
    </form>
  )
}
