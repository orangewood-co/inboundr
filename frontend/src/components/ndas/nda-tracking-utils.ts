import { useSyncExternalStore } from "react"

import type { StatusTone } from "@/components/status-badge"
import { formatDate, formatDateTime } from "@/lib/format"
import { NDA_FIELD_META, ndaSignerColor, type NdaDetail, type NdaSigner } from "@/lib/ndas"

/** Mirrors MANUAL_REMINDER_COOLDOWN_MS in nda-signing.service.ts. */
export const REMINDER_COOLDOWN_MS = 5 * 60 * 1000
export const EXPIRY_WARNING_MS = 3 * 24 * 60 * 60 * 1000
export const LIVE_REFRESH_MS = 20_000

/* ------------------------------------------------------------------ */
/* Clock                                                                */
/* ------------------------------------------------------------------ */

const CLOCK_STEP_MS = 15_000

// Bucketed so consecutive snapshot reads agree, as useSyncExternalStore requires.
function readClock(): number {
  return Math.floor(Date.now() / CLOCK_STEP_MS) * CLOCK_STEP_MS
}

function subscribeClock(onChange: () => void): () => void {
  const timer = window.setInterval(onChange, CLOCK_STEP_MS / 3)
  return () => window.clearInterval(timer)
}

/** The current time, ticking every 15 seconds, for relative labels and cooldowns. */
export function useNow(): number {
  return useSyncExternalStore(subscribeClock, readClock, readClock)
}

/* ------------------------------------------------------------------ */
/* Formatting                                                           */
/* ------------------------------------------------------------------ */

const relativeFormatter = new Intl.RelativeTimeFormat("en-IN", { numeric: "auto" })
const listFormatter = new Intl.ListFormat("en", { style: "long", type: "conjunction" })

const RELATIVE_DIVISIONS = [
  { amount: 60, unit: "second" },
  { amount: 60, unit: "minute" },
  { amount: 24, unit: "hour" },
  { amount: 7, unit: "day" },
  { amount: 4.345, unit: "week" },
  { amount: 12, unit: "month" },
  { amount: Number.POSITIVE_INFINITY, unit: "year" },
] as const

export function toTime(value: string | null | undefined): number | null {
  if (!value) return null
  const time = new Date(value).getTime()
  return Number.isNaN(time) ? null : time
}

/** "3 hours ago" / "in 2 days", measured against `now` so it re-renders with the clock. */
export function relativeTime(value: string | null | undefined, now: number): string {
  const time = toTime(value)
  if (time === null) return "-"
  let duration = (time - now) / 1000
  // The clock is floored to its step, so something that just happened can sit slightly ahead of it.
  if (Math.abs(duration) < 60) return duration <= CLOCK_STEP_MS / 1000 ? "just now" : "in under a minute"
  for (const division of RELATIVE_DIVISIONS) {
    if (Math.abs(duration) < division.amount) {
      return relativeFormatter.format(Math.round(duration), division.unit)
    }
    duration /= division.amount
  }
  return "-"
}

export function formatNames(names: string[]): string {
  return listFormatter.format(names)
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

/** First 10 and last 8 characters, enough to compare fingerprints by eye. */
export function shortHash(hash: string): string {
  return hash.length > 22 ? `${hash.slice(0, 10)}…${hash.slice(-8)}` : hash
}

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

export function sameEmail(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase())
}

/* ------------------------------------------------------------------ */
/* Routing                                                              */
/* ------------------------------------------------------------------ */

export function isOpenSigner(signer: NdaSigner): boolean {
  return signer.status === "pending" || signer.status === "sent" || signer.status === "viewed"
}

/**
 * The routing position that may sign right now, or null when everyone may
 * (signing order off). Mirrors isSignerTurn in nda-signing.service.ts.
 */
export function currentTurnOrder(nda: NdaDetail): number | null {
  if (!nda.signingOrderEnabled) return null
  const unsigned = nda.signers.filter((signer) => signer.status !== "signed")
  if (unsigned.length === 0) return null
  return Math.min(...unsigned.map((signer) => signer.order))
}

export function isSignersTurn(nda: NdaDetail, signer: NdaSigner): boolean {
  if (nda.status !== "sent" || !isOpenSigner(signer)) return false
  const turn = currentTurnOrder(nda)
  return turn === null || signer.order === turn
}

export interface RoutedSigner {
  signer: NdaSigner
  /** Position in nda.signers, which decides the signer's color. */
  colorIndex: number
}

export function routedSigners(nda: NdaDetail): RoutedSigner[] {
  return nda.signers
    .map((signer, colorIndex) => ({ signer, colorIndex }))
    .sort((a, b) => a.signer.order - b.signer.order || a.colorIndex - b.colorIndex)
}

export function reminderCooldownLeft(signer: NdaSigner, now: number): number {
  const last = toTime(signer.lastReminderAt)
  if (last === null) return 0
  return Math.max(0, last + REMINDER_COOLDOWN_MS - now)
}

/** Signers a "remind everyone" request would email right now. */
export function remindableSigners(nda: NdaDetail, now: number): NdaSigner[] {
  return nda.signers.filter(
    (signer) => isSignersTurn(nda, signer) && reminderCooldownLeft(signer, now) === 0
  )
}

export interface ReminderOutcome {
  reminded: NdaSigner[]
  /** Claimed for a reminder, but the email failed. */
  failed: NdaSigner[]
  /** Untouched, which the server only does inside the cooldown. */
  skipped: NdaSigner[]
}

/**
 * What a reminder request did to each signer whose turn it was, read from the
 * server's copy before and after: a "reminder_sent" event means it went out,
 * a moved lastReminderAt without one means the email failed.
 */
export function reminderOutcome(before: NdaDetail, after: NdaDetail, signerId?: string): ReminderOutcome {
  const seenEvents = new Set(before.events.map((event) => event._id))
  const remindedIds = new Set(
    after.events
      .filter((event) => event.type === "reminder_sent" && !seenEvents.has(event._id))
      .map((event) => event.signerId)
  )
  const previous = new Map(before.signers.map((signer) => [signer.id, signer]))
  const outcome: ReminderOutcome = { reminded: [], failed: [], skipped: [] }
  for (const signer of after.signers) {
    const earlier = previous.get(signer.id)
    if (!earlier || !isSignersTurn(before, earlier) || (signerId && signer.id !== signerId)) continue
    if (remindedIds.has(signer.id)) outcome.reminded.push(signer)
    else if (signer.lastReminderAt !== earlier.lastReminderAt) outcome.failed.push(signer)
    else outcome.skipped.push(signer)
  }
  return outcome
}

export function minutesLabel(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000))
  return plural(minutes, "minute")
}

/* ------------------------------------------------------------------ */
/* Document overlays                                                    */
/* ------------------------------------------------------------------ */

/** A field box drawn over the preview; geometry follows NdaField. */
export interface NdaFieldOverlay {
  id: string
  page: number
  x: number
  y: number
  width: number
  height: number
  color: string
  label: string
  title: string
}

/**
 * Fields that still wait for a signature. Signed fields are already stamped
 * into the "current" PDF, and a terminal NDA has nothing left to point at.
 */
export function pendingFieldOverlays(nda: NdaDetail): NdaFieldOverlay[] {
  if (nda.status !== "sent") return []
  const signers = new Map(nda.signers.map((signer, index) => [signer.id, { signer, index }]))
  return nda.fields.flatMap((field) => {
    const entry = signers.get(field.signerId)
    if (!entry || entry.signer.status === "signed") return []
    const fieldLabel = field.label || NDA_FIELD_META[field.type].label
    const firstName = entry.signer.name.split(/\s+/)[0] || entry.signer.name
    return [
      {
        id: field.id,
        page: field.page,
        x: field.x,
        y: field.y,
        width: field.width,
        height: field.height,
        color: ndaSignerColor(entry.index),
        label: `${firstName}: ${fieldLabel}`,
        title: `${entry.signer.name} has not filled this ${fieldLabel.toLowerCase()} field yet`,
      },
    ]
  })
}

/* ------------------------------------------------------------------ */
/* Status sentence                                                      */
/* ------------------------------------------------------------------ */

export interface NdaStatusSummary {
  tone: StatusTone
  headline: string
  /** What is going on in more detail and what, if anything, to do next. */
  detail: string | null
}

function waitingDetail(signer: NdaSigner, now: number): string {
  if (signer.emailError) {
    return `The email to ${signer.name} could not be delivered. Copy their signing link to share it yourself, or correct their email address.`
  }
  if (signer.status === "viewed") {
    return `${signer.name} opened it ${relativeTime(signer.viewedAt, now)} but hasn't signed yet.`
  }
  if (signer.status === "sent") {
    return `${signer.name} hasn't opened it yet. It was sent ${relativeTime(signer.sentAt, now)}.`
  }
  return `The request to ${signer.name} hasn't been emailed yet. Send a reminder to email it now.`
}

export function describeNdaStatus(
  nda: NdaDetail,
  { now, viewerEmail }: { now: number; viewerEmail: string | null }
): NdaStatusSummary {
  switch (nda.status) {
    case "sent": {
      const open = nda.signers.filter(isOpenSigner)
      const upNow = open.filter((signer) => isSignersTurn(nda, signer))
      const undelivered = upNow.filter((signer) => signer.emailError)
      const mine = upNow.find((signer) => sameEmail(signer.email, viewerEmail))
      const total = nda.signers.length

      // The last signature landed but completion (certificate, emails) is still being recorded.
      if (open.length === 0) {
        return {
          tone: "success",
          headline: "Every party has signed",
          detail: "The certified copy is being prepared and will appear here in a moment.",
        }
      }

      const headline =
        total === 1 && open[0]
          ? `Waiting for ${open[0].name} to sign`
          : `Waiting for ${open.length} of ${plural(total, "signer")}`

      const parts: string[] = []
      if (undelivered.length > 1) {
        parts.push(
          `Emails to ${formatNames(undelivered.map((signer) => signer.name))} could not be delivered. Copy their signing links to share them yourself, or correct their email addresses.`
        )
      } else if (undelivered[0]) {
        parts.push(waitingDetail(undelivered[0], now))
      } else if (mine) {
        parts.push("It's your turn to sign.")
      } else if (upNow.length === 1) {
        parts.push(waitingDetail(upNow[0], now))
      } else if (upNow.length > 1) {
        const viewed = upNow.filter((signer) => signer.status === "viewed").length
        parts.push(
          viewed > 0
            ? `${plural(viewed, "signer has", "signers have")} opened it but not signed yet.`
            : "None of them have opened it yet."
        )
      }
      if (nda.signingOrderEnabled && open.length > upNow.length) {
        const later = open.length - upNow.length
        parts.push(
          `${plural(later, "more signer")} ${later === 1 ? "receives" : "receive"} it after that, in order.`
        )
      }

      const expiresAt = toTime(nda.expiresAt)
      const expiringSoon = expiresAt !== null && expiresAt - now <= EXPIRY_WARNING_MS
      if (expiringSoon && expiresAt !== null) {
        parts.push(
          expiresAt > now
            ? `It expires ${relativeTime(nda.expiresAt, now)}.`
            : "The signing deadline has passed; it will be marked expired shortly."
        )
      }

      return {
        tone: undelivered.length > 0 || expiringSoon ? "warning" : "info",
        headline,
        detail: parts.length > 0 ? parts.join(" ") : null,
      }
    }

    case "completed":
      return {
        tone: "success",
        headline: `Completed on ${formatDate(nda.completedAt)}: every party has signed`,
        detail:
          "The signed PDF includes a certificate of completion with each signer's details, timestamps and IP addresses.",
      }

    case "declined": {
      const decliner = nda.signers.find((signer) => signer.status === "declined")
      return {
        tone: "destructive",
        headline: decliner ? `Declined by ${decliner.name}` : "Declined",
        detail: [
          `Declined on ${formatDateTime(decliner?.declinedAt ?? nda.declinedAt)}.`,
          decliner?.declineReason ? `Reason: "${decliner.declineReason}".` : "No reason was given.",
          "Duplicate it to send a revised version.",
        ].join(" "),
      }
    }

    case "voided": {
      const voidEvent = [...nda.events].reverse().find((event) => event.type === "voided")
      const byYou = voidEvent ? sameEmail(voidEvent.actorEmail, viewerEmail) : false
      const actor = byYou ? "you" : voidEvent?.actorName || "a teammate"
      return {
        tone: "neutral",
        headline: `Voided by ${actor} on ${formatDate(nda.voidedAt)}`,
        detail: [
          nda.voidReason ? `Reason: "${nda.voidReason}".` : null,
          "Signing links no longer work. Duplicate it to send a new version.",
        ]
          .filter(Boolean)
          .join(" "),
      }
    }

    case "expired":
      return {
        tone: "warning",
        headline: `Expired on ${formatDate(nda.expiredAt ?? nda.expiresAt)}`,
        detail: `${
          nda.signedCount === 0
            ? "No one signed"
            : `Only ${nda.signedCount} of ${plural(nda.signerCount, "signer")} signed`
        } before the deadline. Duplicate it to send it again with a new deadline.`,
      }

    default:
      return { tone: "neutral", headline: "Draft", detail: null }
  }
}

/* ------------------------------------------------------------------ */
/* Clipboard                                                            */
/* ------------------------------------------------------------------ */

/**
 * Copies text that has to be fetched first. Safari drops clipboard access
 * once a click handler awaits a request, so the pending text goes into a
 * ClipboardItem synchronously and the browser waits for it.
 */
export async function copyFetchedText(
  load: () => Promise<string>
): Promise<{ value: string; copied: boolean }> {
  const text = load()
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": text.then((value) => new Blob([value], { type: "text/plain" })),
        }),
      ])
      return { value: await text, copied: true }
    } catch {
      // Fall through: a request error is rethrown below, a clipboard error retried.
    }
  }
  const value = await text
  try {
    await navigator.clipboard.writeText(value)
    return { value, copied: true }
  } catch {
    return { value, copied: false }
  }
}
