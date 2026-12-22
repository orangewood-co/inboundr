import { useEffect, useMemo, useState } from "react"
import { Tabs } from "radix-ui"
import { CheckIcon, PenLineIcon, TypeIcon } from "lucide-react"

import { Label } from "@/components/ui/label"

import type { AdoptedMark, DrawnStrokes, MarkKind, SignatureFontId } from "./draft"
import { DrawPad } from "./draw-pad"
import { describeError, initialsFrom } from "./format"
import { Sheet, SheetBody, SheetFooter } from "./sheet"
import {
  exportStrokes,
  INK_COLOR,
  renderTypedMark,
  SIGNATURE_FONTS,
  signatureFont,
  unwritableCharacters,
} from "./signature-render"
import { inputClass } from "./styles"
import { SignButton, Spinner } from "./ui"

const PAD_ASPECT: Record<MarkKind, number> = { signature: 2.2, initials: 1.5 }
const MAX_TYPED: Record<MarkKind, number> = { signature: 80, initials: 6 }
// One letter is a real set of initials (a single name), never a signature.
const MIN_LETTERS: Record<MarkKind, number> = { signature: 2, initials: 1 }
/**
 * The least ink that can be adopted, in multiples of the pad's height so it
 * means the same on every screen: total stroke length, and the larger side of
 * the box around all strokes. A tap or a short tick falls well below both.
 */
const MIN_INK: Record<MarkKind, { length: number; extent: number }> = {
  signature: { length: 0.8, extent: 0.25 },
  initials: { length: 0.35, extent: 0.2 },
}

function hasEnoughInk(strokes: DrawnStrokes | null, kind: MarkKind): boolean {
  if (!strokes) return false
  const height = strokes.width / PAD_ASPECT[kind]
  let length = 0
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const group of strokes.groups) {
    group.points.forEach((point, index) => {
      left = Math.min(left, point.x)
      right = Math.max(right, point.x)
      top = Math.min(top, point.y)
      bottom = Math.max(bottom, point.y)
      const previous = group.points[index - 1]
      if (previous) length += Math.hypot(point.x - previous.x, point.y - previous.y)
    })
  }
  const extent = Math.max(right - left, bottom - top)
  return length >= MIN_INK[kind].length * height && extent >= MIN_INK[kind].extent * height
}

function letterCount(text: string): number {
  return text.match(/\p{L}/gu)?.length ?? 0
}

/** The styles that can write all of `text`, in display order. */
function writableFonts(text: string) {
  return SIGNATURE_FONTS.filter((font) => unwritableCharacters(text, font).length === 0)
}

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
  const [unsaved, setUnsaved] = useState<string | null>(null)
  // Captured when the dialog opens so the title doesn't flip to "Change"
  // while the sheet animates out after adopting.
  const [changing, setChanging] = useState(Boolean(current))
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setChanging(Boolean(current))
    else setUnsaved(null)
  }
  const noun = kind === "signature" ? "signature" : "initials"
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      dismissible={!busy}
      unsaved={unsaved}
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
        onUnsavedChange={setUnsaved}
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
  /** The question to ask before discarding unadopted work, or null when there is none. */
  onUnsavedChange: (question: string | null) => void
  onCancel: () => void
  onAdopt: (mark: AdoptedMark) => void
}

function SignatureForm({
  kind,
  signerName,
  current,
  applying,
  onBusyChange,
  onUnsavedChange,
  onCancel,
  onAdopt,
}: SignatureFormProps) {
  const source = current?.source
  // What the form opened with, to tell new work from what was already adopted.
  const [initial] = useState(() => {
    const text =
      source?.kind === "typed"
        ? source.text
        : (kind === "signature" ? signerName.trim() : initialsFrom(signerName)).slice(0, MAX_TYPED[kind])
    const fontId = source?.kind === "typed" ? source.fontId : (writableFonts(text)[0] ?? SIGNATURE_FONTS[0]).id
    return { text, fontId, strokes: source?.kind === "drawn" ? source.strokes : null }
  })
  const [tab, setTab] = useState<"draw" | "type">(() => {
    if (source) return source.kind === "typed" ? "type" : "draw"
    if (window.matchMedia("(pointer: coarse)").matches) return "draw"
    // A name the handwriting styles can't write would only greet the signer
    // with an explanation; drawing works for every script.
    return writableFonts(initial.text).length > 0 ? "type" : "draw"
  })
  const [strokes, setStrokes] = useState<DrawnStrokes | null>(initial.strokes)
  const [text, setText] = useState(initial.text)
  const [fontId, setFontId] = useState<SignatureFontId>(initial.fontId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const noun = kind === "signature" ? "signature" : "initials"
  // Normalized so the previews, the coverage check and the image all see the
  // same characters (a decomposed accent could otherwise fall back to another font).
  const typed = text.normalize("NFC").trim()
  const missing = useMemo(
    () => new Map(SIGNATURE_FONTS.map((font) => [font.id, unwritableCharacters(typed, font)])),
    [typed]
  )
  const usable = SIGNATURE_FONTS.filter((font) => missing.get(font.id)?.length === 0)
  // When the chosen style can't write what was typed, the first one that can
  // is used and shown as selected; deleting the letters brings the choice back.
  const selectedFontId = usable.some((font) => font.id === fontId) ? fontId : (usable[0]?.id ?? fontId)
  // When no style can write it, name what even the closest style is missing.
  const blocking =
    usable.length === 0 ? [...missing.values()].reduce((fewest, chars) => (chars.length < fewest.length ? chars : fewest)) : []
  const tooFewLetters = typed.length > 0 && letterCount(typed) < MIN_LETTERS[kind]
  const enoughInk = hasEnoughInk(strokes, kind)

  const canAdopt = tab === "draw" ? enoughInk : typed.length > 0 && !tooFewLetters && usable.length > 0
  const actionLabel = applying ? (kind === "signature" ? "Adopt and sign" : "Adopt and initial") : "Adopt"

  const drawn = strokes !== null && strokes !== initial.strokes
  const retyped = text.trim() !== initial.text.trim() || fontId !== initial.fontId
  const unsaved = drawn ? "Discard your drawing?" : retyped ? "Discard your changes?" : null
  useEffect(() => onUnsavedChange(unsaved), [onUnsavedChange, unsaved])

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
        const dataUrl = await renderTypedMark(typed, signatureFont(selectedFontId))
        onAdopt({ image: { dataUrl, kind: "typed" }, source: { kind: "typed", text: typed, fontId: selectedFontId } })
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
                hint={
                  strokes && !enoughInk
                    ? kind === "signature"
                      ? "That's too small to use. Draw your full signature."
                      : "That's too small to use. Draw your initials a little larger."
                    : undefined
                }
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
                aria-describedby="sign-typed-note"
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault()
                    void adopt()
                  }
                }}
              />
              <p id="sign-typed-note" aria-live="polite" className="text-xs text-stone-500 empty:hidden">
                {tooFewLetters && blocking.length === 0
                  ? MIN_LETTERS[kind] === 1
                    ? "Type at least one letter."
                    : `Type at least ${MIN_LETTERS[kind]} letters.`
                  : ""}
              </p>
            </div>
            {blocking.length > 0 ? (
              <div className="grid gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-900 ring-1 ring-amber-600/20 ring-inset">
                <p>
                  These handwriting styles can't write “{blocking[0]}”
                  {blocking.length > 1 ? " and some of the other letters" : ""}. Draw your {noun} instead, or type{" "}
                  {kind === "signature" ? "it" : "them"} in Latin letters.
                </p>
                <SignButton variant="secondary" onClick={() => setTab("draw")} className="justify-self-start">
                  <PenLineIcon aria-hidden />
                  Draw instead
                </SignButton>
              </div>
            ) : (
              <fieldset className="grid gap-1.5">
                <legend className="mb-1.5 text-[13px] font-medium text-stone-600">Style</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {SIGNATURE_FONTS.map((font, index) => {
                    const writable = missing.get(font.id)?.length === 0
                    return (
                      <label
                        key={font.id}
                        className={`relative flex h-16 items-center overflow-hidden rounded-xl border border-stone-200 bg-white pr-9 pl-4 transition has-checked:border-(--sign-accent-text) has-checked:ring-2 has-checked:ring-(--sign-accent-ring) has-focus-visible:ring-4 has-focus-visible:ring-(--sign-accent-ring) ${
                          writable ? "cursor-pointer hover:border-stone-300" : "cursor-not-allowed bg-stone-50"
                        }`}
                      >
                        <input
                          type="radio"
                          name="sign-typed-style"
                          value={font.id}
                          checked={selectedFontId === font.id}
                          disabled={!writable}
                          onChange={() => setFontId(font.id)}
                          aria-label={`Style ${index + 1}, ${font.family}${writable ? "" : ", can't write these letters"}`}
                          className="peer sr-only"
                        />
                        {writable ? (
                          <span
                            aria-hidden
                            className="truncate leading-[1.6]"
                            style={{
                              // Only styles that can write every character are shown, so
                              // the fallback appears only while the face loads and the
                              // preview matches the adopted image.
                              fontFamily: `"${font.family}", cursive`,
                              fontSize: `${(kind === "signature" ? 26 : 30) * font.scale}px`,
                              color: typed ? INK_COLOR : "#d6d3d1",
                            }}
                          >
                            {typed || (kind === "signature" ? "Your name" : "AB")}
                          </span>
                        ) : (
                          <span aria-hidden className="text-sm text-stone-500">
                            Can't write these letters
                          </span>
                        )}
                        <span
                          aria-hidden
                          className="absolute top-1/2 right-3 hidden size-5 -translate-y-1/2 items-center justify-center rounded-full bg-(--sign-accent) text-(--sign-on-accent) peer-checked:flex"
                        >
                          <CheckIcon className="size-3" strokeWidth={3} />
                        </span>
                      </label>
                    )
                  })}
                </div>
              </fieldset>
            )}
          </Tabs.Content>
        </Tabs.Root>
        <p className="mt-4 text-xs leading-relaxed text-stone-500">
          By selecting {actionLabel}, I agree that this {kind === "signature" ? "signature" : "set of initials"} is my
          electronic {noun} and is as legally binding as my handwritten {noun}.
        </p>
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
      </SheetFooter>
    </>
  )
}
