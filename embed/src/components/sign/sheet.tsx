import { type ReactNode, type RefObject, useCallback, useRef } from "react"
import { Dialog } from "radix-ui"
import { XIcon } from "lucide-react"

import { iconButtonClass } from "./styles"

interface SheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children: ReactNode
  /** False while work is in flight: Escape, outside clicks and the close button do nothing. */
  dismissible?: boolean
  size?: "sm" | "md"
  initialFocusRef?: RefObject<HTMLElement | null>
}

/**
 * Keeps the overlay glued to the visual viewport so a bottom sheet sits above
 * the on-screen keyboard instead of behind it (iOS Safari and Chrome on
 * Android both shrink only the visual viewport when the keyboard opens).
 */
function useVisualViewportFit() {
  const cleanupRef = useRef<(() => void) | null>(null)
  return useCallback((node: HTMLDivElement | null) => {
    cleanupRef.current?.()
    cleanupRef.current = null
    const viewport = window.visualViewport
    if (!node || !viewport) return
    const update = () => {
      node.style.top = `${viewport.offsetTop}px`
      node.style.height = `${viewport.height}px`
    }
    update()
    viewport.addEventListener("resize", update)
    viewport.addEventListener("scroll", update)
    cleanupRef.current = () => {
      viewport.removeEventListener("resize", update)
      viewport.removeEventListener("scroll", update)
    }
  }, [])
}

export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  children,
  dismissible = true,
  size = "md",
  initialFocusRef,
}: SheetProps) {
  const fitToViewport = useVisualViewportFit()
  const descriptionProps = description ? {} : { "aria-describedby": undefined }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !dismissible) return
        onOpenChange(next)
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          ref={fitToViewport}
          className="sign-sheet-overlay fixed inset-x-0 top-0 z-50 flex h-full items-end justify-center bg-stone-950/45 sm:items-center sm:p-6"
        >
          <Dialog.Content
            aria-modal="true"
            {...descriptionProps}
            onOpenAutoFocus={(event) => {
              if (!initialFocusRef?.current) return
              event.preventDefault()
              initialFocusRef.current.focus()
            }}
            className={`sign-sheet relative flex max-h-[calc(100%-1.5rem)] w-full flex-col overflow-hidden rounded-t-[1.75rem] bg-white shadow-2xl shadow-stone-950/20 outline-none sm:max-h-full sm:rounded-[1.75rem] ${
              size === "sm" ? "sm:max-w-md" : "sm:max-w-lg"
            }`}
          >
            <div aria-hidden className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-stone-200 sm:hidden" />
            <div className="shrink-0 px-5 pt-3 pr-14 sm:px-7 sm:pt-6 sm:pr-16">
              <Dialog.Title className="font-display text-xl font-semibold tracking-tight text-stone-900">{title}</Dialog.Title>
              {description ? (
                <Dialog.Description className="mt-1 text-sm leading-relaxed text-stone-500">{description}</Dialog.Description>
              ) : null}
            </div>
            {children}
            <Dialog.Close
              aria-label="Close"
              disabled={!dismissible}
              className={`${iconButtonClass} absolute top-2 right-2 sm:top-3.5 sm:right-3.5`}
            >
              <XIcon />
            </Dialog.Close>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function SheetBody({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-4 pb-2 sm:px-7 ${className}`}>{children}</div>
}

export function SheetFooter({ children }: { children: ReactNode }) {
  return (
    <div className="shrink-0 border-t border-stone-100 px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-7 sm:pt-4 sm:pb-6">
      {children}
    </div>
  )
}
