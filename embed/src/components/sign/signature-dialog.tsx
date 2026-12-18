import { useState } from "react"
import { Tabs } from "radix-ui"
import { CheckIcon, PenLineIcon, TypeIcon } from "lucide-react"

import { Label } from "@/components/ui/label"

import type { AdoptedMark, DrawnStrokes, MarkKind, SignatureFontId } from "./draft"
import { DrawPad } from "./draw-pad"
import { describeError, initialsFrom } from "./format"
import { Sheet, SheetBody, SheetFooter } from "./sheet"
import { exportStrokes, INK_COLOR, renderTypedMark, SIGNATURE_FONTS, signatureFont } from "./signature-render"
import { inputClass } from "./styles"
import { SignButton, Spinner } from "./ui"

const PAD_ASPECT: Record<MarkKind, number> = { signature: 2.2, initials: 1.5 }
const MAX_TYPED: Record<MarkKind, number> = { signature: 80, initials: 6 }

interface SignatureDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  kind: MarkKind
  signerName: string
  current: AdoptedMark | null
  /** True when adopting also signs the field the signer just tapped. */
  applying: boolean
  onAdopt: (mark: AdoptedMark) => void
}

export function SignatureDialog({ open, onOpenChange, kind, signerName, current, applying, onAdopt }: SignatureDialogProps) {
  const [busy, setBusy] = useState(false)
  // Captured when the dialog opens so the title doesn't flip to "Change"
  // while the sheet animates out after adopting.
  const [changing, setChanging] = useState(Boolean(current))
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setChanging(Boolean(current))
  }
  const noun = kind === "signature" ? "signature" : "initials"
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      dismissible={!busy}
      title={changing ? `Change your ${noun}` : `Adopt your ${noun}`}
      description={
        kind === "signature"
          ? "Draw or type your signature. You'll use it for every signature field in this document."
          : "Draw or type your initials. You'll use them for every initials field in this document."
      }
    >
      <SignatureForm
        kind={kind}
        signerName={signerName}
        current={current}
        applying={applying}
        onBusyChange={setBusy}
        onCancel={() => onOpenChange(false)}
        onAdopt={onAdopt}
      />
    </Sheet>
  )
}

interface SignatureFormProps {
  kind: MarkKind
  signerName: string
  current: AdoptedMark | null
  applying: boolean
  onBusyChange: (busy: boolean) => void
  onCancel: () => void
  onAdopt: (mark: AdoptedMark) => void
}

function SignatureForm({ kind, signerName, current, applying, onBusyChange, onCancel, onAdopt }: SignatureFormProps) {
  const source = current?.source
  const [tab, setTab] = useState<"draw" | "type">(() => {
    if (source) return source.kind === "typed" ? "type" : "draw"
    return window.matchMedia("(pointer: coarse)").matches ? "draw" : "type"
  })
  const [strokes, setStrokes] = useState<DrawnStrokes | null>(source?.kind === "drawn" ? source.strokes : null)
  const [text, setText] = useState(() => {
    if (source?.kind === "typed") return source.text
    return (kind === "signature" ? signerName.trim() : initialsFrom(signerName)).slice(0, MAX_TYPED[kind])
  })
  const [fontId, setFontId] = useState<SignatureFontId>(source?.kind === "typed" ? source.fontId : SIGNATURE_FONTS[0].id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const noun = kind === "signature" ? "signature" : "initials"
  const typed = text.trim()
  const canAdopt = tab === "draw" ? Boolean(strokes) : typed.length > 0
  const actionLabel = applying ? (kind === "signature" ? "Adopt and sign" : "Adopt and initial") : "Adopt"

  async function adopt() {
    if (!canAdopt || busy) return
    setBusy(true)
    onBusyChange(true)
    setError(null)
    try {
      if (tab === "draw" && strokes) {
        const dataUrl = exportStrokes(strokes, PAD_ASPECT[kind])
        onAdopt({ image: { dataUrl, kind: "drawn" }, source: { kind: "drawn", strokes } })
      } else {
        const dataUrl = await renderTypedMark(typed, signatureFont(fontId))
        onAdopt({ image: { dataUrl, kind: "typed" }, source: { kind: "typed", text: typed, fontId } })
      }
    } catch (err) {
      setError(describeError(err, `We couldn't create your ${noun}. Please try again.`))
    } finally {
      setBusy(false)
      onBusyChange(false)
    }
  }

  const tabClass =
    "inline-flex min-h-10 items-center justify-center gap-2 rounded-[0.65rem] text-sm pointer-coarse:min-h-11 font-semibold text-stone-500 outline-none transition hover:text-stone-800 focus-visible:ring-4 focus-visible:ring-stone-900/10 data-[state=active]:bg-white data-[state=active]:text-stone-900 data-[state=active]:shadow-sm [&_svg]:size-4"

  return (
    <>
      <SheetBody>
        <Tabs.Root
          value={tab}
          onValueChange={(value) => {
            setTab(value === "type" ? "type" : "draw")
            setError(null)
          }}
        >
          <Tabs.List aria-label={`How to create your ${noun}`} className="grid grid-cols-2 gap-1 rounded-xl bg-stone-100 p-1">
            <Tabs.Trigger value="draw" className={tabClass}>
              <PenLineIcon aria-hidden />
              Draw
            </Tabs.Trigger>
            <Tabs.Trigger value="type" className={tabClass}>
              <TypeIcon aria-hidden />
              Type
            </Tabs.Trigger>
          </Tabs.List>

          <Tabs.Content value="draw" className="mt-4 outline-none">
            <div className={kind === "initials" ? "mx-auto max-w-72" : undefined}>
              <DrawPad
                aspect={PAD_ASPECT[kind]}
                initial={strokes}
                onChange={setStrokes}
                label={kind === "signature" ? "Signature drawing area" : "Initials drawing area"}
                placeholder={kind === "signature" ? "Sign here" : "Initial here"}
              />
            </div>
          </Tabs.Content>

          <Tabs.Content value="type" className="mt-4 grid gap-4 outline-none">
            <div className="grid gap-1.5">
              <Label htmlFor="sign-typed-text">{kind === "signature" ? "Full name" : "Initials"}</Label>
              <input
                id="sign-typed-text"
                className={inputClass}
                value={text}
                maxLength={MAX_TYPED[kind]}
                autoComplete={kind === "signature" ? "name" : "off"}
                autoCapitalize={kind === "signature" ? "words" : "characters"}
                spellCheck={false}
                enterKeyHint="done"
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault()
                    void adopt()
                  }
                }}
              />
            </div>
            <fieldset className="grid gap-1.5">
              <legend className="mb-1.5 text-[13px] font-medium text-stone-600">Style</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {SIGNATURE_FONTS.map((font, index) => (
                  <label
                    key={font.id}
                    className="relative flex h-16 cursor-pointer items-center overflow-hidden rounded-xl border border-stone-200 bg-white pr-9 pl-4 transition hover:border-stone-300 has-checked:border-(--sign-accent-text) has-checked:ring-2 has-checked:ring-(--sign-accent-ring) has-focus-visible:ring-4 has-focus-visible:ring-(--sign-accent-ring)"
                  >
                    <input
                      type="radio"
                      name="sign-typed-style"
                      value={font.id}
                      checked={fontId === font.id}
                      onChange={() => setFontId(font.id)}
                      aria-label={`Style ${index + 1}, ${font.family}`}
                      className="peer sr-only"
                    />
                    <span
                      aria-hidden
                      className="truncate leading-[1.6]"
                      style={{
                        fontFamily: `"${font.family}", cursive`,
                        fontSize: `${(kind === "signature" ? 26 : 30) * font.scale}px`,
                        color: typed ? INK_COLOR : "#d6d3d1",
                      }}
                    >
                      {typed || (kind === "signature" ? "Your name" : "AB")}
                    </span>
                    <span
                      aria-hidden
                      className="absolute top-1/2 right-3 hidden size-5 -translate-y-1/2 items-center justify-center rounded-full bg-(--sign-accent) text-(--sign-on-accent) peer-checked:flex"
                    >
                      <CheckIcon className="size-3" strokeWidth={3} />
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          </Tabs.Content>
        </Tabs.Root>
      </SheetBody>
      <SheetFooter>
        {error ? (
          <p role="alert" className="mb-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        ) : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <SignButton variant="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </SignButton>
          <SignButton onClick={() => void adopt()} disabled={!canAdopt || busy}>
            {busy ? <Spinner /> : null}
            {actionLabel}
          </SignButton>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-stone-500">
          By selecting {actionLabel}, I agree that this {kind === "signature" ? "signature" : "set of initials"} is my
          electronic {noun} and is as legally binding as my handwritten {noun}.
        </p>
      </SheetFooter>
    </>
  )
}
