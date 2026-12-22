export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger"

const BASE =
  "inline-flex min-h-11 select-none items-center justify-center gap-2 rounded-xl px-4 text-[15px] font-semibold whitespace-nowrap transition-[background-color,color,box-shadow,filter] duration-150 outline-none focus-visible:ring-4 disabled:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0"

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "bg-(--sign-accent) text-(--sign-on-accent) shadow-sm ring-1 ring-black/5 ring-inset hover:brightness-95 active:brightness-90 focus-visible:ring-(--sign-accent-ring) disabled:bg-stone-200 disabled:text-stone-400 disabled:shadow-none",
  secondary:
    "border border-stone-300 bg-white text-stone-800 hover:bg-stone-50 active:bg-stone-100 focus-visible:ring-stone-900/10 disabled:border-stone-200 disabled:text-stone-400",
  ghost: "text-stone-700 hover:bg-stone-100 active:bg-stone-200/70 focus-visible:ring-stone-900/10 disabled:text-stone-300",
  danger:
    "bg-red-600 text-white shadow-sm hover:bg-red-700 active:bg-red-800 focus-visible:ring-red-600/25 disabled:bg-stone-200 disabled:text-stone-400 disabled:shadow-none",
}

export function buttonClass(variant: ButtonVariant = "primary", extra = ""): string {
  return `${BASE} ${VARIANTS[variant]} ${extra}`
}

/** 16px text on every screen size so iOS Safari never zooms in on focus. */
export const inputClass =
  "flex h-12 w-full rounded-xl border border-stone-300/80 bg-white px-3.5 text-base text-stone-900 shadow-[0_1px_1px_rgb(28_25_23/0.03)] outline-none transition placeholder:text-stone-400 focus-visible:border-(--sign-accent-text) focus-visible:ring-4 focus-visible:ring-(--sign-accent-ring) disabled:opacity-50"

export const iconButtonClass =
  "inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-stone-600 transition-colors outline-none hover:bg-stone-100 hover:text-stone-900 focus-visible:ring-4 focus-visible:ring-stone-900/10 disabled:pointer-events-none disabled:text-stone-300 [&_svg]:size-[18px]"
