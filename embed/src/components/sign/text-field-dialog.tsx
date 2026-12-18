import { type RefObject, useRef, useState } from "react"

import { Label } from "@/components/ui/label"
import type { SigningField } from "@/lib/sign-api"

import { fieldLabel, MAX_FIELD_LENGTH } from "./format"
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
  onOpenChange: (open: boolean) => void
  onSave: (value: string) => void
}

export function TextFieldDialog({ field, value, onOpenChange, onSave }: TextFieldDialogProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  // Keeps the title in place while the sheet animates out after `field` is cleared.
  const [shown, setShown] = useState<SigningField | null>(field)
  if (field && field !== shown) setShown(field)
  const label = shown ? fieldLabel(shown) : ""

  return (
    <Sheet
      open={Boolean(field)}
      onOpenChange={onOpenChange}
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
          inputRef={inputRef}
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
  inputRef: RefObject<HTMLInputElement | null>
  onCancel: () => void
  onSave: (value: string) => void
}

function TextFieldForm({ field, label, value, inputRef, onCancel, onSave }: TextFieldFormProps) {
  const [draft, setDraft] = useState(value)
  const inputId = `sign-field-${field.id}`
  const missing = field.required && draft.trim().length === 0

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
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
            aria-describedby={`${inputId}-hint`}
            onChange={(event) => setDraft(event.target.value)}
            className={inputClass}
          />
          <p id={`${inputId}-hint`} className="flex justify-between gap-3 text-xs text-stone-500">
            <span>{missing ? "This field is required to finish." : "This text will appear on the document."}</span>
            {draft.length > MAX_FIELD_LENGTH - 100 ? (
              <span className="tabular-nums">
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
