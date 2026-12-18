import type { ReactNode } from "react"
import { DropdownMenu } from "radix-ui"
import { BanIcon, ChevronDownIcon, DownloadIcon, EllipsisIcon, PenLineIcon } from "lucide-react"

import type { SigningSession } from "@/lib/sign-api"

import { OrgMark } from "./ui"

interface SignHeaderProps {
  session: SigningSession
  actions?: ReactNode
}

export function SignHeader({ session, actions }: SignHeaderProps) {
  return (
    <header className="relative z-20 flex min-h-14 shrink-0 items-center gap-3 border-b border-stone-200/80 bg-white pt-[env(safe-area-inset-top)] pr-[max(0.5rem,env(safe-area-inset-right))] pl-[max(0.875rem,env(safe-area-inset-left))] sm:min-h-16 sm:gap-4 sm:pr-[max(1rem,env(safe-area-inset-right))] sm:pl-[max(1.25rem,env(safe-area-inset-left))]">
      <OrgMark organization={session.organization} compact />
      <span aria-hidden className="h-6 w-px shrink-0 bg-stone-200" />
      <div className="min-w-0 flex-1 py-2">
        <p className="truncate text-sm leading-tight font-semibold text-stone-900 sm:text-[15px]">{session.nda.title}</p>
        <p className="truncate text-xs text-stone-500">
          {session.nda.reference}
          <span className="max-sm:hidden"> · From {session.sender.name || session.organization.name}</span>
        </p>
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </header>
  )
}

interface OtherActionsMenuProps {
  downloadUrl: string
  canChangeSignature: boolean
  canChangeInitials: boolean
  onChangeSignature: () => void
  onChangeInitials: () => void
  onDecline: () => void
}

const itemClass =
  "flex min-h-11 cursor-pointer select-none items-center gap-3 rounded-lg px-3 text-sm font-medium text-stone-700 outline-none data-highlighted:bg-stone-100 data-highlighted:text-stone-900 [&_svg]:size-4 [&_svg]:text-stone-400"

export function OtherActionsMenu({
  downloadUrl,
  canChangeSignature,
  canChangeInitials,
  onChangeSignature,
  onChangeInitials,
  onDecline,
}: OtherActionsMenuProps) {
  // Dialogs are opened on the next tick so the menu can return focus to its
  // trigger first; the dialog then restores focus there when it closes.
  const later = (action: () => void) => () => window.setTimeout(action, 0)

  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        aria-label="Other actions"
        className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl px-2.5 text-sm font-semibold text-stone-700 outline-none transition hover:bg-stone-100 focus-visible:ring-4 focus-visible:ring-stone-900/10 data-[state=open]:bg-stone-100 sm:border sm:border-stone-200 sm:px-3.5 [&_svg]:size-4"
      >
        <EllipsisIcon aria-hidden className="sm:hidden" />
        <span className="max-sm:hidden">Other actions</span>
        <ChevronDownIcon aria-hidden className="text-stone-400 max-sm:hidden" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="z-40 min-w-56 rounded-2xl border border-stone-200 bg-white p-1.5 shadow-xl shadow-stone-900/10"
        >
          <DropdownMenu.Item asChild className={itemClass}>
            <a href={downloadUrl} target="_blank" rel="noopener noreferrer">
              <DownloadIcon aria-hidden />
              Download PDF
            </a>
          </DropdownMenu.Item>
          {canChangeSignature ? (
            <DropdownMenu.Item className={itemClass} onSelect={later(onChangeSignature)}>
              <PenLineIcon aria-hidden />
              Change signature
            </DropdownMenu.Item>
          ) : null}
          {canChangeInitials ? (
            <DropdownMenu.Item className={itemClass} onSelect={later(onChangeInitials)}>
              <PenLineIcon aria-hidden />
              Change initials
            </DropdownMenu.Item>
          ) : null}
          <DropdownMenu.Separator className="mx-1.5 my-1 h-px bg-stone-100" />
          <DropdownMenu.Item
            className={`${itemClass} text-red-700 data-highlighted:bg-red-50 data-highlighted:text-red-800 [&_svg]:text-red-500`}
            onSelect={later(onDecline)}
          >
            <BanIcon aria-hidden />
            Decline to sign
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
