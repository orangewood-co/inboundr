import { useId, useState } from "react"
import { format } from "date-fns"
import { CalendarIcon, CircleAlertIcon, SendIcon, XIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import {
  NDA_REMINDER_OPTIONS,
  ndaSignerColor,
  type NdaDetail,
} from "@/lib/ndas"

import {
  signerLabel,
  type DraftSigner,
  type SignerFieldCount,
} from "./nda-prepare-utils"

export interface NdaDeliverySettings {
  message: string
  /** ISO timestamp (end of the chosen day, local time) or null for no expiry. */
  expiresAt: string | null
  reminderIntervalDays: number | null
  signingOrderEnabled: boolean
}

const REMINDER_OFF = "off"

function reminderToValue(days: number | null): string {
  return days === null ? REMINDER_OFF : String(days)
}

function valueToReminder(value: string): number | null {
  return value === REMINDER_OFF ? null : Number(value)
}

function toDateValue(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${date.getFullYear()}-${month}-${day}`
}

function parseDateValue(value: string): Date | undefined {
  const [year, month, day] = value.split("-").map(Number)
  if (!year || !month || !day) return undefined
  return new Date(year, month - 1, day)
}

function endOfDay(value: string): Date | null {
  const date = parseDateValue(value)
  if (!date) return null
  date.setHours(23, 59, 59, 999)
  return date
}

function initialExpiry(expiresAt: string | null): string {
  if (!expiresAt) return ""
  const date = new Date(expiresAt)
  return Number.isNaN(date.getTime()) ? "" : toDateValue(date)
}

export interface NdaPrepareSendDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  nda: NdaDetail
  /** The editor's current title, which may be newer than the saved one. */
  title: string
  signers: DraftSigner[]
  fieldCounts: ReadonlyMap<string, SignerFieldCount>
  /** Rejects with the server's message when sending fails. */
  onSend: (settings: NdaDeliverySettings) => Promise<void>
}

export function NdaPrepareSendDialog({
  open,
  onOpenChange,
  ...props
}: NdaPrepareSendDialogProps) {
  const [sending, setSending] = useState(false)

  return (
    <Dialog open={open} onOpenChange={(next) => !sending && onOpenChange(next)}>
      <DialogContent
        showCloseButton={!sending}
        className="flex max-h-[calc(100svh-2rem)] flex-col gap-0 p-0 sm:max-w-lg"
        onInteractOutside={(event) => sending && event.preventDefault()}
      >
        {/* Mounted only while open, so every review starts from the saved settings. */}
        <SendForm
          {...props}
          sending={sending}
          onSendingChange={setSending}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

function SendForm({
  nda,
  title,
  signers,
  fieldCounts,
  onSend,
  sending,
  onSendingChange,
  onCancel,
}: Omit<NdaPrepareSendDialogProps, "open" | "onOpenChange"> & {
  sending: boolean
  onSendingChange: (sending: boolean) => void
  onCancel: () => void
}) {
  const ids = {
    message: useId(),
    expiry: useId(),
    reminders: useId(),
    order: useId(),
  }
  const [message, setMessage] = useState(nda.message)
  const [expiry, setExpiry] = useState(() => initialExpiry(nda.expiresAt))
  const [expiryOpen, setExpiryOpen] = useState(false)
  const [reminder, setReminder] = useState(() =>
    reminderToValue(nda.reminderIntervalDays)
  )
  const [signingOrder, setSigningOrder] = useState(nda.signingOrderEnabled)
  const [error, setError] = useState<string | null>(null)

  const canOrder = signers.length > 1
  const ordered = canOrder && signingOrder
  const today = new Date()
  const tomorrow = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() + 1
  )
  const expiryDate = parseDateValue(expiry)

  async function handleSubmit() {
    setError(null)
    let expiresAt: string | null = null
    if (expiry) {
      const end = endOfDay(expiry)
      if (!end || end.getTime() <= Date.now()) {
        setError("Expiry date must be in the future.")
        return
      }
      expiresAt = end.toISOString()
    }

    onSendingChange(true)
    try {
      await onSend({
        message: message.trim(),
        expiresAt,
        reminderIntervalDays: valueToReminder(reminder),
        signingOrderEnabled: ordered,
      })
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : "Failed to send the NDA"
      )
    } finally {
      onSendingChange(false)
    }
  }

  return (
    <>
      <DialogHeader className="border-b p-5 pr-12">
        <DialogTitle>Review and Send</DialogTitle>
        <DialogDescription>
          Each signer gets an email with a private link to review and sign
          &ldquo;{title}&rdquo;.
        </DialogDescription>
      </DialogHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5">
        <section className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold">Recipients</h3>
            <span className="text-xs text-muted-foreground">
              {ordered
                ? "Emailed one at a time, top to bottom"
                : "Everyone is emailed at once"}
            </span>
          </div>
          <ol className="divide-y rounded-lg border">
            {signers.map((signer, index) => {
              const count = fieldCounts.get(signer.id)?.total ?? 0
              return (
                <li
                  key={signer.id}
                  className="flex items-center gap-3 px-3 py-2.5"
                >
                  <span
                    aria-hidden
                    className="flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white tabular-nums"
                    style={{ backgroundColor: ndaSignerColor(index) }}
                  >
                    {index + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {signerLabel(signer, index)}
                      {signer.role ? (
                        <span className="font-normal text-muted-foreground">
                          {" "}
                          &middot; {signer.role}
                        </span>
                      ) : null}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {signer.email.trim()}
                    </p>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {count === 1 ? "1 field" : `${count} fields`}
                  </span>
                </li>
              )
            })}
          </ol>
        </section>

        {canOrder ? (
          <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
            <div className="min-w-0">
              <Label htmlFor={ids.order} className="text-sm">
                Set signing order
              </Label>
              <p className="mt-1 text-xs text-muted-foreground">
                Signers are emailed one at a time in list order. Each one gets
                the request after the previous signer has signed.
              </p>
            </div>
            <Switch
              id={ids.order}
              checked={signingOrder}
              disabled={sending}
              onCheckedChange={setSigningOrder}
            />
          </div>
        ) : null}

        <div className="grid gap-1.5">
          <Label htmlFor={ids.message}>Message to signers</Label>
          <textarea
            id={ids.message}
            value={message}
            maxLength={2000}
            rows={3}
            disabled={sending}
            placeholder="Add a note for the signing request email (optional)"
            className="min-h-20 w-full resize-y rounded-md border border-input bg-transparent px-2.5 py-2 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 dark:bg-input/30"
            onChange={(event) => setMessage(event.target.value)}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid content-start gap-1.5">
            <Label htmlFor={ids.expiry}>Expires on</Label>
            <div className="flex items-center gap-1">
              <Popover open={expiryOpen} onOpenChange={setExpiryOpen}>
                <PopoverTrigger asChild>
                  <Button
                    id={ids.expiry}
                    type="button"
                    variant="outline"
                    disabled={sending}
                    // Names the button with its value; the label alone would hide the chosen date.
                    aria-label={`Expires on, ${expiryDate ? format(expiryDate, "d MMMM yyyy") : "no expiry"}`}
                    data-empty={!expiryDate}
                    className="min-w-0 flex-1 justify-start font-normal data-[empty=true]:text-muted-foreground"
                  >
                    <CalendarIcon className="size-3.5" />
                    {expiryDate
                      ? format(expiryDate, "dd MMM yyyy")
                      : "No expiry"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={expiryDate}
                    onSelect={(date) => {
                      setExpiry(date ? toDateValue(date) : "")
                      setExpiryOpen(false)
                    }}
                    disabled={{ before: tomorrow }}
                    defaultMonth={expiryDate ?? tomorrow}
                    startMonth={new Date(today.getFullYear(), today.getMonth())}
                    endMonth={new Date(today.getFullYear() + 5, 11)}
                    captionLayout="dropdown"
                    autoFocus
                  />
                </PopoverContent>
              </Popover>
              {expiry ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={sending}
                  aria-label="Clear expiry date"
                  onClick={() => setExpiry("")}
                >
                  <XIcon />
                </Button>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              Signers can&apos;t sign after this date.
            </p>
          </div>

          <div className="grid content-start gap-1.5">
            <Label htmlFor={ids.reminders}>Automatic reminders</Label>
            <Select
              value={reminder}
              onValueChange={setReminder}
              disabled={sending}
            >
              <SelectTrigger id={ids.reminders} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {NDA_REMINDER_OPTIONS.map((option) => (
                  <SelectItem
                    key={reminderToValue(option.value)}
                    value={reminderToValue(option.value)}
                  >
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Nudges anyone who hasn&apos;t signed yet.
            </p>
          </div>
        </div>

        {error ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive"
          >
            <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}
      </div>

      <DialogFooter className="border-t p-4">
        <Button variant="outline" disabled={sending} onClick={onCancel}>
          Cancel
        </Button>
        <Button disabled={sending} onClick={() => void handleSubmit()}>
          {sending ? (
            <Spinner className="size-3.5" data-icon="inline-start" />
          ) : (
            <SendIcon data-icon="inline-start" />
          )}
          Send for Signature
        </Button>
      </DialogFooter>
    </>
  )
}
