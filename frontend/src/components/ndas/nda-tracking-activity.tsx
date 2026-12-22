import { useId, useState, type ComponentType } from "react"
import {
  BadgeCheckIcon,
  BanIcon,
  BellIcon,
  CircleIcon,
  CircleXIcon,
  DownloadIcon,
  EyeIcon,
  FilePlusIcon,
  HourglassIcon,
  LinkIcon,
  MailWarningIcon,
  SendIcon,
  ShieldCheckIcon,
  SignatureIcon,
  UserPenIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { formatFullDateTime } from "@/lib/format"
import type { NdaEvent } from "@/lib/ndas"
import { cn } from "@/lib/utils"

import { relativeTime } from "./nda-tracking-utils"

const COLLAPSED_COUNT = 8

const EVENT_STYLES: Record<string, { icon: ComponentType<{ className?: string }>; className: string }> = {
  created: { icon: FilePlusIcon, className: "bg-muted text-muted-foreground" },
  sent: { icon: SendIcon, className: "bg-info/10 text-info" },
  email_failed: { icon: MailWarningIcon, className: "bg-destructive/10 text-destructive" },
  viewed: { icon: EyeIcon, className: "bg-warning/10 text-warning" },
  consent_accepted: { icon: ShieldCheckIcon, className: "bg-muted text-muted-foreground" },
  signed: { icon: SignatureIcon, className: "bg-success/10 text-success" },
  declined: { icon: CircleXIcon, className: "bg-destructive/10 text-destructive" },
  reminder_sent: { icon: BellIcon, className: "bg-info/10 text-info" },
  link_copied: { icon: LinkIcon, className: "bg-muted text-muted-foreground" },
  signer_updated: { icon: UserPenIcon, className: "bg-muted text-muted-foreground" },
  voided: { icon: BanIcon, className: "bg-muted text-foreground" },
  expired: { icon: HourglassIcon, className: "bg-warning/10 text-warning" },
  completed: { icon: BadgeCheckIcon, className: "bg-success/15 text-success" },
  downloaded: { icon: DownloadIcon, className: "bg-muted text-muted-foreground" },
}

const FALLBACK_STYLE = { icon: CircleIcon, className: "bg-muted text-muted-foreground" }

/** The audit trail, newest first. */
export function NdaTrackingActivity({ events, now }: { events: NdaEvent[]; now: number }) {
  const headingId = useId()
  const [expanded, setExpanded] = useState(false)
  const newestFirst = [...events].reverse()
  const visible = expanded ? newestFirst : newestFirst.slice(0, COLLAPSED_COUNT)
  const hidden = newestFirst.length - visible.length

  return (
    <section aria-labelledby={headingId} className="px-4 py-5 md:px-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={headingId} className="text-sm font-semibold">
          Activity
        </h2>
        <span className="text-xs text-muted-foreground">Newest first</span>
      </div>

      {visible.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No activity recorded yet.</p>
      ) : (
        <ol className="mt-4 flex flex-col">
          {visible.map((event, index) => {
            const style = EVENT_STYLES[event.type] ?? FALLBACK_STYLE
            const Icon = style.icon
            const isLast = index === visible.length - 1
            return (
              <li key={event._id} className={cn("relative flex gap-3", !isLast && "pb-4")}>
                {!isLast ? (
                  <span aria-hidden className="absolute top-7 bottom-1 left-3 w-px -translate-x-1/2 bg-border" />
                ) : null}
                <span
                  aria-hidden
                  className={cn(
                    "relative flex size-6 shrink-0 items-center justify-center rounded-full",
                    style.className
                  )}
                >
                  <Icon className="size-3.5" />
                </span>
                <div className="min-w-0 flex-1 pt-0.5">
                  <p className="text-sm leading-snug break-words">{event.description}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    <time
                      dateTime={event.createdAt ?? undefined}
                      title={formatFullDateTime(event.createdAt)}
                    >
                      {relativeTime(event.createdAt, now)}
                    </time>
                    {event.actorType === "signer" && event.ip ? <> · IP {event.ip}</> : null}
                  </p>
                </div>
              </li>
            )
          })}
        </ol>
      )}

      {newestFirst.length > COLLAPSED_COUNT ? (
        <Button
          variant="ghost"
          size="xs"
          className="mt-3 text-muted-foreground"
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show Fewer" : `Show ${hidden} Older ${hidden === 1 ? "Event" : "Events"}`}
        </Button>
      ) : null}
    </section>
  )
}
