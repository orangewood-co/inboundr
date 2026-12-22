import type { ComponentProps, ReactNode } from "react"
import { CalendarXIcon, UsersIcon, XIcon } from "lucide-react"

import { DatePicker } from "@/components/date-picker"
import { SearchablePickerDialog } from "@/components/searchable-picker-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { NDA_REMINDER_OPTIONS } from "@/lib/ndas"
import { cn } from "@/lib/utils"

import {
  describedBy,
  fetchNdaCustomers,
  reminderToSelectValue,
  selectValueToReminder,
  spokenDate,
  type NdaCustomerOption,
  type NdaDeliveryValues,
} from "./nda-new-utils"

export function NdaNewSection({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn("rounded-xl border bg-card", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold">{title}</h2>
          {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      <div className="grid gap-4 p-5">{children}</div>
    </section>
  )
}

/** Label + control + hint/error, wired up for screen readers. */
export function NdaNewField({
  id,
  label,
  optional,
  hint,
  error,
  className,
  labelFor = true,
  children,
}: {
  id: string
  label: ReactNode
  optional?: boolean
  hint?: ReactNode
  error?: string
  className?: string
  /** False when the control cannot take an id (the label is then purely visual). */
  labelFor?: boolean
  children: ReactNode
}) {
  return (
    <div className={cn("grid content-start gap-2", className)}>
      <Label htmlFor={labelFor ? id : undefined} className="text-xs">
        {label}
        {optional ? <span className="font-normal text-muted-foreground">(optional)</span> : null}
      </Label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  )
}

export function NdaNewInput({
  id,
  label,
  optional,
  hint,
  error,
  className,
  value,
  onValueChange,
  ...props
}: {
  id: string
  label: ReactNode
  optional?: boolean
  hint?: ReactNode
  error?: string
  className?: string
  value: string
  onValueChange: (value: string) => void
} & Omit<ComponentProps<"input">, "id" | "value" | "onChange" | "className">) {
  return (
    <NdaNewField id={id} label={label} optional={optional} hint={hint} error={error} className={className}>
      <Input
        id={id}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error, hint)}
        {...props}
      />
    </NdaNewField>
  )
}

export const NDA_TEXTAREA_CLASS =
  "flex min-h-20 w-full rounded-md border border-input bg-transparent px-2.5 py-2 text-base shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40"

export function NdaNewTextarea({
  id,
  label,
  optional,
  hint,
  error,
  className,
  value,
  onValueChange,
  rows = 3,
  ...props
}: {
  id: string
  label: ReactNode
  optional?: boolean
  hint?: ReactNode
  error?: string
  className?: string
  value: string
  onValueChange: (value: string) => void
  rows?: number
} & Omit<ComponentProps<"textarea">, "id" | "value" | "onChange" | "className" | "rows">) {
  return (
    <NdaNewField id={id} label={label} optional={optional} hint={hint} error={error} className={className}>
      <textarea
        id={id}
        rows={rows}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error, hint)}
        className={cn(NDA_TEXTAREA_CLASS, "resize-y")}
        {...props}
      />
    </NdaNewField>
  )
}

/** Date picker field; the picker renders its own button, so focus targets the wrapper id. */
export function NdaNewDateField({
  id,
  label,
  optional,
  hint,
  error,
  value,
  onValueChange,
  clearable,
  placeholder,
  className,
}: {
  id: string
  label: string
  optional?: boolean
  hint?: ReactNode
  error?: string
  value: string
  onValueChange: (value: string) => void
  clearable?: boolean
  placeholder?: string
  className?: string
}) {
  return (
    <NdaNewField
      id={id}
      label={label}
      optional={optional}
      hint={hint}
      error={error}
      labelFor={false}
      className={className}
    >
      <div id={id} className="flex items-center gap-1.5">
        <div className="min-w-0 flex-1">
          <DatePicker
            value={value}
            onChange={onValueChange}
            placeholder={placeholder}
            // The button's own text (the date) is replaced by this name, so it has to carry the value too.
            aria-label={`${label}, ${spokenDate(value) ?? (placeholder ?? "not set").toLowerCase()}`}
            className={cn(error && "border-destructive ring-3 ring-destructive/20")}
          />
        </div>
        {clearable && value ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => onValueChange("")}
            aria-label={`Clear ${label.toLowerCase()}`}
          >
            <CalendarXIcon className="size-4" />
          </Button>
        ) : null}
      </div>
    </NdaNewField>
  )
}

/** Message, expiry, reminders and signing order: identical for both create flows. */
export function NdaNewDeliveryFields({
  idPrefix,
  value,
  onChange,
  errors,
  signingOrderHint,
}: {
  idPrefix: string
  value: NdaDeliveryValues
  onChange: (patch: Partial<NdaDeliveryValues>) => void
  errors: Record<string, string>
  signingOrderHint: string
}) {
  const reminderId = `${idPrefix}-reminders`
  const orderId = `${idPrefix}-signing-order`

  return (
    <>
      <NdaNewTextarea
        id={`${idPrefix}-message`}
        label="Message to signers"
        optional
        value={value.message}
        onValueChange={(message) => onChange({ message })}
        placeholder="Add a short note that appears in the signature request email."
        maxLength={2000}
        rows={3}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <NdaNewDateField
          id={`${idPrefix}-expiry`}
          label="Expiry date"
          optional
          value={value.expiresOn}
          onValueChange={(expiresOn) => onChange({ expiresOn })}
          error={errors[`${idPrefix}-expiry`]}
          hint="Signing links stop working after this day."
          placeholder="No expiry"
          clearable
        />
        <NdaNewField id={reminderId} label="Automatic reminders" hint="Emails anyone who has not signed yet.">
          <Select
            value={reminderToSelectValue(value.reminderIntervalDays)}
            onValueChange={(next) => onChange({ reminderIntervalDays: selectValueToReminder(next) })}
          >
            <SelectTrigger id={reminderId} className="w-full" aria-describedby={`${reminderId}-hint`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {NDA_REMINDER_OPTIONS.map((option) => (
                <SelectItem key={option.label} value={reminderToSelectValue(option.value)}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </NdaNewField>
      </div>
      <div className="flex items-start justify-between gap-4 rounded-lg border bg-muted/30 p-4">
        <div className="grid gap-1">
          <Label htmlFor={orderId} className="text-sm">
            Signing order
          </Label>
          <p id={`${orderId}-hint`} className="text-xs text-muted-foreground">
            {signingOrderHint}
          </p>
        </div>
        <Switch
          id={orderId}
          checked={value.signingOrderEnabled}
          onCheckedChange={(signingOrderEnabled) => onChange({ signingOrderEnabled })}
          aria-describedby={`${orderId}-hint`}
        />
      </div>
    </>
  )
}

export function NdaNewCustomerPicker({
  open,
  onOpenChange,
  onSelect,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (customer: NdaCustomerOption) => void
}) {
  return (
    <SearchablePickerDialog<NdaCustomerOption>
      open={open}
      onOpenChange={onOpenChange}
      title="Pick a Customer"
      placeholder="Search customers by name, company or email…"
      fetchItems={fetchNdaCustomers}
      getKey={(customer) => customer._id}
      renderItem={(customer) => ({
        title: customer.company || customer.name,
        subtitle: [customer.company ? customer.name : null, customer.email].filter(Boolean).join(" · "),
      })}
      onSelect={onSelect}
    />
  )
}

/** Confirms leaving a page whose edits would be lost; pairs with useNdaLeaveGuard or useBlocker. */
export function NdaUnsavedChangesDialog({
  open,
  description,
  onStay,
  onLeave,
}: {
  open: boolean
  description: ReactNode
  onStay: () => void
  onLeave: () => void
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onStay()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Discard Unsaved Changes?</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onStay}>
            Keep Editing
          </Button>
          <Button variant="destructive" onClick={onLeave}>
            Discard Changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Shows which customer record the counterparty is linked to, with a way to unlink it. */
export function NdaNewLinkedCustomer({
  label,
  onUnlink,
  children,
}: {
  label: string
  onUnlink: () => void
  children?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
      <UsersIcon className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        {label ? (
          <>
            Linked to customer <span className="font-medium text-foreground">{label}</span>
          </>
        ) : (
          "Linked to a customer record"
        )}
      </span>
      {children}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={onUnlink}
        aria-label="Unlink customer"
      >
        <XIcon />
      </Button>
    </div>
  )
}
