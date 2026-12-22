import { useEffect, useRef, useState } from "react"
import { ArrowRightIcon, CalendarClockIcon, FileSignatureIcon } from "lucide-react"

import { acceptSigningConsent, type SigningSession } from "@/lib/sign-api"

import { describeError, formatDeadline, isSigningSession } from "./format"
import { ContactSender, OrgMark, PartyList, SecuredNote, SignButton, Spinner } from "./ui"

interface WelcomeStepProps {
  token: string
  session: SigningSession
  onSessionChange: (session: SigningSession) => void
  /** Reads the session again and shows whatever changed. */
  refreshSession: () => Promise<SigningSession | null>
}

export function WelcomeStep({ token, session, onSessionChange, refreshSession }: WelcomeStepProps) {
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [now] = useState(() => Date.now())
  const headingRef = useRef<HTMLHeadingElement>(null)
  const { nda, sender, organization, signer } = session
  const senderName = sender.name || organization.name
  const deadline = nda.expiresAt ? formatDeadline(nda.expiresAt, now) : null

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true })
  }, [])

  async function accept() {
    if (!agreed || busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await acceptSigningConsent(token)
      if (!isSigningSession(next)) throw new Error("Something went wrong. Please try again.")
      onSessionChange(next)
    } catch (err) {
      setError(describeError(err, "We couldn't record your agreement. Please try again."))
      setBusy(false)
      // The request is refused once the document is voided, expired or
      // declined, and an unanswered one may still have landed; either way the
      // session shows where things stand instead of a dead end.
      void refreshSession()
    }
  }

  return (
    <div className="h-full overflow-y-auto overscroll-contain bg-stone-100">
      <main className="mx-auto flex min-h-full w-full max-w-xl flex-col px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-6 sm:pt-12 sm:pb-12">
        <div className="overflow-hidden rounded-[1.75rem] bg-white shadow-xl shadow-stone-900/[0.06] ring-1 ring-stone-900/5">
          <div className="border-b border-stone-100 px-5 pt-6 pb-6 sm:px-8 sm:pt-8">
            <OrgMark organization={organization} />
            <p className="mt-7 inline-flex items-center gap-1.5 rounded-full bg-(--sign-accent-soft) px-2.5 py-1 text-xs font-semibold text-(--sign-accent-text)">
              <FileSignatureIcon aria-hidden className="size-3.5" />
              Signature requested
            </p>
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="mt-3 font-display text-[1.6rem] leading-[1.15] font-semibold tracking-tight text-balance break-words text-stone-900 outline-none sm:text-[2rem]"
            >
              {senderName} sent you <span className="text-(--sign-accent-text)">{nda.title}</span> to review and sign
            </h1>
            {deadline ? (
              <p className="mt-4 flex items-start gap-2 text-sm text-stone-600">
                <CalendarClockIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-stone-400" />
                <span>
                  Please sign by <span className="font-semibold text-stone-800">{deadline.label}</span>
                  {deadline.urgency ? (
                    <span className="ml-2 rounded-md bg-amber-50 px-1.5 py-0.5 text-xs font-semibold text-amber-800 ring-1 ring-amber-600/20 ring-inset">
                      {deadline.urgency}
                    </span>
                  ) : null}
                </span>
              </p>
            ) : null}
          </div>

          <div className="grid gap-6 px-5 py-6 sm:px-8">
            {nda.message.trim() ? (
              <figure className="rounded-2xl bg-stone-50 px-4 py-4 ring-1 ring-stone-200/70 ring-inset">
                <figcaption className="text-xs font-semibold tracking-wide text-stone-500 uppercase">
                  Message from {senderName}
                </figcaption>
                <blockquote className="mt-2 text-[15px] leading-relaxed break-words whitespace-pre-line text-stone-700">
                  {nda.message.trim()}
                </blockquote>
              </figure>
            ) : null}

            <section aria-labelledby="sign-parties-heading" className="grid gap-2.5">
              <h2 id="sign-parties-heading" className="text-xs font-semibold tracking-wide text-stone-500 uppercase">
                Parties
              </h2>
              <PartyList parties={session.parties} />
            </section>

            <div className="grid gap-4 rounded-2xl border border-stone-200 p-4">
              <label htmlFor="sign-consent" className="flex cursor-pointer items-start gap-3">
                <input
                  id="sign-consent"
                  type="checkbox"
                  checked={agreed}
                  onChange={(event) => setAgreed(event.target.checked)}
                  aria-describedby="sign-consent-detail"
                  className="mt-0.5 size-5 shrink-0 cursor-pointer rounded accent-(--sign-accent-text)"
                />
                <span className="text-[15px] leading-snug font-semibold text-stone-900">
                  I agree to use electronic records and signatures
                </span>
              </label>
              <p id="sign-consent-detail" className="-mt-1 pl-8 text-sm leading-relaxed text-stone-500">
                You'll review and sign this document online instead of on paper, and your electronic signature will be
                legally binding, just like a handwritten one. If you'd prefer paper, contact {senderName} instead.
              </p>
              {error ? (
                <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
                  {error}
                </p>
              ) : null}
              <SignButton onClick={() => void accept()} disabled={!agreed || busy} className="w-full">
                {busy ? <Spinner /> : null}
                Continue
                {busy ? null : <ArrowRightIcon aria-hidden />}
              </SignButton>
            </div>

            <ContactSender sender={sender} />
          </div>
        </div>

        <p className="mt-5 px-4 text-center text-xs leading-relaxed text-stone-500">
          This signing link was sent to <span className="font-medium text-stone-700">{signer.email}</span>. Please don't
          forward it.
        </p>
        <SecuredNote className="mt-2" />
      </main>
    </div>
  )
}
