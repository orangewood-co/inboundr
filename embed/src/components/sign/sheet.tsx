import { type ReactNode, type RefObject, useCallback, useEffect, useId, useRef, useState } from "react"
import { Dialog } from "radix-ui"
import { XIcon } from "lucide-react"

import { iconButtonClass } from "./styles"
import { SignButton } from "./ui"

interface SheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children: ReactNode
  /** False while work is in flight: Escape, outside clicks and the close button do nothing. */
  dismissible?: boolean
  /**
   * Set while the sheet holds input that closing would throw away, as the
   * question to ask before discarding it. Outside presses are then ignored
   * and Escape asks first; Cancel and the close button still close at once.
   */
  unsaved?: string | null
  size?: "sm" | "md"
  initialFocusRef?: RefObject<HTMLElement | null>
}

// Below this visible height (a phone held sideways, or the keyboard open on a
// small phone) the sheet scrolls as one piece; see sign.css.
const COMPACT_HEIGHT = 512

/**
 * Keeps the overlay glued to the visual viewport so a bottom sheet sits above
 * the on-screen keyboard instead of behind it (iOS Safari and Chrome on
 * Android both shrink only the visual viewport when the keyboard opens). It
 * also publishes the visible height for layouts that size to it.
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
      node.style.setProperty("--sign-viewport-height", `${viewport.height}px`)
      node.toggleAttribute("data-compact", viewport.height < COMPACT_HEIGHT)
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
  unsaved = null,
  size = "md",
  initialFocusRef,
}: SheetProps) {
  const fitToViewport = useVisualViewportFit()
  const descriptionProps = description ? {} : { "aria-describedby": undefined }
  const contentRef = useRef<HTMLDivElement>(null)
  const keepRef = useRef<HTMLButtonElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const confirmId = useId()
  const [confirming, setConfirming] = useState(false)
  if (confirming && (!open || !unsaved)) setConfirming(false)

  useEffect(() => {
    if (!confirming) return
    keepRef.current?.focus()
    keepRef.current?.scrollIntoView({ block: "nearest" })
  }, [confirming])

  function askToDiscard() {
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setConfirming(true)
  }

  function keepEditing() {
    setConfirming(false)
    returnFocusRef.current?.focus()
  }

  /** A small lift, so an ignored tap outside still feels noticed. */
  function nudge() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    contentRef.current?.animate(
      [{ transform: "translateY(0)" }, { transform: "translateY(-6px)" }, { transform: "translateY(0)" }],
      { duration: 240, easing: "ease-out" }
    )
  }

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
            ref={contentRef}
            aria-modal="true"
            {...descriptionProps}
            onOpenAutoFocus={(event) => {
              if (!initialFocusRef?.current) return
              event.preventDefault()
              initialFocusRef.current.focus()
            }}
            onInteractOutside={(event) => {
              // A stray tap on the dimmed page must not throw away a drawing
              // or typed text.
              if (!unsaved || !dismissible) return
              event.preventDefault()
              nudge()
            }}
            onEscapeKeyDown={(event) => {
              if (!unsaved || !dismissible) return
              event.preventDefault()
              if (confirming) keepEditing()
              else askToDiscard()
            }}
            className={`sign-sheet relative flex max-h-[calc(100%-1.5rem)] w-full flex-col overflow-hidden rounded-t-[1.75rem] bg-white shadow-2xl shadow-stone-950/20 outline-none sm:max-h-full sm:rounded-[1.75rem] ${
              size === "sm" ? "sm:max-w-md" : "sm:max-w-lg"
            }`}
          >
            <div aria-hidden className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-stone-200 sm:hidden" />
            <div className="sign-sheet__header shrink-0 px-5 pt-3 pr-14 sm:px-7 sm:pt-6 sm:pr-16">
              <Dialog.Title className="font-display text-xl font-semibold tracking-tight text-stone-900">{title}</Dialog.Title>
              {description ? (
                <Dialog.Description className="mt-1 text-sm leading-relaxed text-stone-500">{description}</Dialog.Description>
              ) : null}
            </div>
            {children}
            {confirming ? (
              <div
                role="alertdialog"
                aria-labelledby={confirmId}
                className="sign-sheet__confirm sticky bottom-0 z-10 shrink-0 border-t border-stone-200 bg-white px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-[0_-12px_30px_-18px_rgb(28_25_23/0.35)] sm:px-7 sm:pb-6"
              >
                <p id={confirmId} className="text-[15px] font-semibold text-stone-900">
                  {unsaved}
                </p>
                <div className="mt-3 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  <SignButton ref={keepRef} variant="secondary" onClick={keepEditing}>
                    Keep editing
                  </SignButton>
                  <SignButton variant="danger" onClick={() => onOpenChange(false)}>
                    Discard
                  </SignButton>
                </div>
              </div>
            ) : null}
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
  return (
    <div className={`sign-sheet__body min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-4 pb-2 sm:px-7 ${className}`}>
      {children}
    </div>
  )
}

export function SheetFooter({ children }: { children: ReactNode }) {
  return (
    <div className="sign-sheet__footer shrink-0 border-t border-stone-100 px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-7 sm:pt-4 sm:pb-6">
      {children}
    </div>
  )
}
