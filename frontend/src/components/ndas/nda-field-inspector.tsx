import { createElement, useId } from "react"
import { CopyIcon, LockIcon, Trash2Icon, XIcon } from "lucide-react"

import { NdaSignerDot } from "@/components/ndas/nda-badges"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { NDA_FIELD_META, ndaSignerColor, type NdaField } from "@/lib/ndas"

import {
  NDA_FIELD_ICONS,
  signerLabel,
  withAlpha,
  type DraftSigner,
} from "./nda-prepare-utils"

export interface NdaFieldInspectorProps {
  field: NdaField
  signers: DraftSigner[]
  onChange: (patch: Partial<NdaField>) => void
  onDuplicate: () => void
  onRemove: () => void
  onClose: () => void
}

export function NdaFieldInspector({
  field,
  signers,
  onChange,
  onDuplicate,
  onRemove,
  onClose,
}: NdaFieldInspectorProps) {
  const ids = {
    heading: useId(),
    signer: useId(),
    label: useId(),
    required: useId(),
  }
  const meta = NDA_FIELD_META[field.type]
  const signerIndex = signers.findIndex(
    (signer) => signer.id === field.signerId
  )
  const color = signerIndex >= 0 ? ndaSignerColor(signerIndex) : "#64748b"
  const isMac =
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad/.test(navigator.userAgent)

  return (
    <section
      aria-labelledby={ids.heading}
      className="flex flex-col gap-3.5 p-4"
    >
      <div className="flex items-center gap-2.5">
        <span
          className="flex size-8 shrink-0 items-center justify-center rounded-md"
          style={{ backgroundColor: withAlpha(color, 0.14), color }}
        >
          {createElement(NDA_FIELD_ICONS[field.type], {
            className: "size-4",
            "aria-hidden": true,
          })}
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={ids.heading} className="truncate text-sm font-semibold">
            {meta.label} Field
          </h2>
          <p className="text-xs text-muted-foreground">Page {field.page + 1}</p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Deselect field"
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor={ids.signer} className="text-xs text-muted-foreground">
          Signer
        </Label>
        <Select
          value={field.signerId}
          onValueChange={(signerId) => onChange({ signerId })}
        >
          <SelectTrigger id={ids.signer} size="sm" className="w-full">
            <SelectValue />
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

      {field.type === "text" ? (
        <div className="grid gap-1.5">
          <Label htmlFor={ids.label} className="text-xs text-muted-foreground">
            Label shown to the signer
          </Label>
          <Input
            id={ids.label}
            value={field.label}
            maxLength={80}
            placeholder="e.g. Registered address"
            className="h-8"
            onChange={(event) => onChange({ label: event.target.value })}
          />
        </div>
      ) : null}

      {meta.fillable ? (
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <Label htmlFor={ids.required} className="text-sm">
              Required
            </Label>
            <p className="mt-1 text-xs text-muted-foreground">
              {field.required
                ? "The signer must fill this in to finish."
                : "The signer can leave this blank."}
            </p>
          </div>
          <Switch
            id={ids.required}
            checked={field.required}
            onCheckedChange={(required) => onChange({ required })}
          />
        </div>
      ) : (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <LockIcon className="size-3.5 shrink-0" />
          This field is always required.
        </p>
      )}

      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          className="flex-1"
          onClick={onDuplicate}
        >
          <CopyIcon />
          Duplicate
        </Button>
        <Button
          variant="destructive"
          size="sm"
          className="flex-1"
          onClick={onRemove}
        >
          <Trash2Icon />
          Delete
        </Button>
      </div>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Drag to move, pull a handle to resize. Arrow keys nudge (hold Shift for
        bigger steps), {isMac ? "⌘D" : "Ctrl+D"} duplicates and Delete removes.
      </p>
    </section>
  )
}
