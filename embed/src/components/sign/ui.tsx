import { type ComponentProps, type ReactNode, useState } from "react"
import { CheckIcon, CircleXIcon, LoaderCircleIcon, LockIcon, MailIcon } from "lucide-react"

import type { SignerStatus, SigningSession } from "@/lib/sign-api"

import { initialsFrom, statusLabel } from "./format"
import { type ButtonVariant, buttonClass } from "./styles"

export function SignButton({
  variant = "primary",
  className = "",
  type = "button",
  ...props
}: ComponentProps<"button"> & { variant?: ButtonVariant }) {
  return <button type={type} className={buttonClass(variant, className)} {...props} />
}

export function Spinner({ className = "size-4" }: { className?: string }) {
  return <LoaderCircleIcon aria-hidden className={`animate-spin motion-reduce:animate-none ${className}`} />
}

export function OrgMark({ organization, compact = false }: { organization: SigningSession["organization"]; compact?: boolean }) {
  const [logoFailed, setLogoFailed] = useState(false)
  if (organization.logoUrl && !logoFailed) {
    return (
      <img
        src={organization.logoUrl}
        alt={organization.name}
        onError={() => setLogoFailed(true)}
        className={`w-auto shrink-0 object-contain object-left ${compact ? "h-7 max-w-28" : "h-10 max-w-44"}`}
      />
    )
  }
  return (
    <span className="flex min-w-0 shrink-0 items-center gap-2">
      <span
        aria-hidden
        className={`flex shrink-0 items-center justify-center rounded-lg bg-(--sign-accent) font-display font-bold text-(--sign-on-accent) ${compact ? "size-7 text-xs" : "size-10 text-sm"}`}
      >
        {initialsFrom(organization.name) || "·"}
      </span>
      <span className={`truncate font-display font-semibold text-stone-900 ${compact ? "max-w-32 text-sm max-sm:hidden" : "text-base"}`}>
        {organization.name}
      </span>
    </span>
  )
}

const STATUS_STYLES: Record<SignerStatus, string> = {
  signed: "bg-emerald-50 text-emerald-700 ring-emerald-600/15",
  declined: "bg-red-50 text-red-700 ring-red-600/15",
  viewed: "bg-amber-50 text-amber-800 ring-amber-600/20",
  sent: "bg-stone-100 text-stone-600 ring-stone-500/15",
  pending: "bg-stone-50 text-stone-500 ring-stone-400/15",
}

export function StatusPill({ status }: { status: SignerStatus }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${STATUS_STYLES[status]}`}
    >
      {status === "signed" ? <CheckIcon aria-hidden className="size-3.5" /> : null}
      {status === "declined" ? <CircleXIcon aria-hidden className="size-3.5" /> : null}
      {statusLabel(status)}
    </span>
  )
}

export function PartyList({ parties, showStatus = true }: { parties: SigningSession["parties"]; showStatus?: boolean }) {
  return (
    <ul className="divide-y divide-stone-100 overflow-hidden rounded-2xl border border-stone-200 bg-white">
      {parties.map((party, index) => (
        <li key={`${index}-${party.name}`} className="flex items-center gap-3 px-4 py-3">
          <span
            aria-hidden
            className={`flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
              party.isYou ? "bg-(--sign-accent) text-(--sign-on-accent)" : "bg-stone-100 text-stone-600"
            }`}
          >
            {initialsFrom(party.name) || index + 1}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="truncate text-sm font-semibold text-stone-900">{party.name}</span>
              {party.isYou ? (
                <span className="rounded-md bg-stone-900 px-1.5 py-0.5 text-[11px] leading-none font-semibold tracking-wide text-white uppercase">
                  You
                </span>
              ) : null}
            </span>
            {party.role ? <span className="block truncate text-xs text-stone-500">{party.role}</span> : null}
          </span>
          {showStatus ? <StatusPill status={party.status} /> : null}
        </li>
      ))}
    </ul>
  )
}

export function ContactSender({ sender, children }: { sender: SigningSession["sender"]; children?: ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-2xl bg-stone-50 px-4 py-3.5 text-sm text-stone-600 ring-1 ring-stone-200/70 ring-inset">
      <MailIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-stone-400" />
      <p className="min-w-0">
        {children ?? "Questions about this document?"} Contact {sender.name || "the sender"} at{" "}
        <a
          href={`mailto:${sender.email}`}
          className="font-medium break-all text-(--sign-accent-text) underline decoration-current/30 underline-offset-2 hover:decoration-current"
        >
          {sender.email}
        </a>
        .
      </p>
    </div>
  )
}

export function SecuredNote({ className = "" }: { className?: string }) {
  return (
    <p className={`flex items-center justify-center gap-1.5 text-xs text-stone-400 ${className}`}>
      <LockIcon aria-hidden className="size-3" />
      Secured by Inboundr
    </p>
  )
}
