import { type ReactNode, useEffect, useRef, useState } from "react"
import { BadgeCheckIcon, BanIcon, CircleSlashIcon, DownloadIcon, HourglassIcon, TimerOffIcon } from "lucide-react"

import { signingDocumentDownloadUrl, type SigningSession } from "@/lib/sign-api"

import { DocumentPane, ZoomControls } from "./document-pane"
import { firstName, formatDate, listNames } from "./format"
import { SignHeader } from "./sign-header"
import { buttonClass } from "./styles"
import { ContactSender, PartyList, SecuredNote } from "./ui"

function useFocusOnMount<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  useEffect(() => {
    ref.current?.focus({ preventScroll: true })
  }, [])
  return ref
}

const TONES = {
  amber: "bg-amber-50 text-amber-600",
  red: "bg-red-50 text-red-600",
  stone: "bg-stone-100 text-stone-500",
}

interface StatusCopy {
  icon: ReactNode
  tone: keyof typeof TONES
  title: string
  body: ReactNode
  detail?: ReactNode
  showParties: boolean
  contactLead: string
}

function describeStatus(session: SigningSession): StatusCopy {
  const { nda, parties, signer, sender, organization } = session
  const senderName = sender.name || organization.name
  const title = <span className="font-semibold text-stone-800">{nda.title}</span>

  switch (session.state) {
    case "waiting": {
      // Parties carry no signing order, but whoever has been emailed and not
      // signed yet is the one holding the turn. Failing that, fall back to
      // unsigned parties listed before this signer.
      const signingNow = parties.filter((party) => !party.isYou && (party.status === "sent" || party.status === "viewed"))
      const youIndex = parties.findIndex((party) => party.isYou)
      const earlier = parties.slice(0, Math.max(0, youIndex)).filter((party) => party.status !== "signed")
      const ahead = signingNow.length > 0 ? signingNow : earlier
      return {
        icon: <HourglassIcon className="size-6" />,
        tone: "amber",
        title: "It's not your turn to sign yet",
        body: (
          <>
            {ahead.length > 0 ? (
              <>
                {listNames(ahead.map((party) => party.name))} {ahead.length === 1 ? "needs" : "need"} to sign {title} before
                you.
              </>
            ) : (
              <>Other parties need to sign {title} before you.</>
            )}{" "}
            We'll email you at <span className="font-medium text-stone-800">{signer.email}</span> as soon as it's your turn.
          </>
        ),
        showParties: true,
        contactLead: "Questions in the meantime?",
      }
    }
    case "declined": {
      const decliner = parties.find((party) => party.status === "declined")
      if (decliner?.isYou) {
        return {
          icon: <BanIcon className="size-6" />,
          tone: "red",
          title: "You declined to sign",
          body: (
            <>
              {senderName} has been notified, and {title} can no longer be signed. There's nothing else you need to do.
            </>
          ),
          showParties: false,
          contactLead: "Declined by mistake?",
        }
      }
      return {
        icon: <BanIcon className="size-6" />,
        tone: "red",
        title: decliner ? `${decliner.name} declined to sign` : "This document was declined",
        body: <>Because {decliner ? "a party" : "someone"} declined, {title} can't be completed. There's nothing for you to sign.</>,
        showParties: true,
        contactLead: "Questions about what happens next?",
      }
    }
    case "voided":
      return {
        icon: <CircleSlashIcon className="size-6" />,
        tone: "stone",
        title: "This document was voided",
        body: (
          <>
            {senderName} cancelled the signing request for {title}. There's nothing for you to sign.
          </>
        ),
        detail: nda.voidReason ? (
          <figure className="rounded-2xl bg-stone-50 px-4 py-3.5 ring-1 ring-stone-200/70 ring-inset">
            <figcaption className="text-xs font-semibold tracking-wide text-stone-500 uppercase">Reason given</figcaption>
            <blockquote className="mt-1.5 text-sm leading-relaxed break-words whitespace-pre-line text-stone-700">
              {nda.voidReason}
            </blockquote>
          </figure>
        ) : undefined,
        showParties: false,
        contactLead: "Questions about this?",
      }
    default:
      return {
        icon: <TimerOffIcon className="size-6" />,
        tone: "stone",
        title: "This signing request has expired",
        body: (
          <>
            The deadline to sign {title}
            {nda.expiresAt ? ` passed on ${formatDate(nda.expiresAt)}` : " has passed"}, so it can no longer be signed.
            If you still need to sign, {senderName} can send you a new request.
          </>
        ),
        showParties: false,
        contactLead: "Need a new link?",
      }
  }
}

/** Waiting, declined, voided and expired: nothing to sign and no document to show. */
export function StatusScreen({ session }: { session: SigningSession }) {
  const headingRef = useFocusOnMount<HTMLHeadingElement>()
  const copy = describeStatus(session)

  return (
    <div className="flex h-full flex-col bg-stone-100">
      <SignHeader session={session} />
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <main className="mx-auto w-full max-w-lg px-3 pt-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-6 sm:pt-16">
          <div className="rounded-[1.75rem] bg-white p-6 shadow-xl shadow-stone-900/[0.06] ring-1 ring-stone-900/5 sm:p-8">
            <span aria-hidden className={`flex size-12 items-center justify-center rounded-2xl ${TONES[copy.tone]}`}>
              {copy.icon}
            </span>
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="mt-5 font-display text-2xl leading-tight font-semibold tracking-tight text-balance break-words text-stone-900 outline-none"
            >
              {copy.title}
            </h1>
            <p className="mt-2 text-[15px] leading-relaxed text-stone-600">{copy.body}</p>
            <div className="mt-6 grid gap-4">
              {copy.detail}
              {copy.showParties ? <PartyList parties={session.parties} /> : null}
              <ContactSender sender={session.sender}>{copy.contactLead}</ContactSender>
            </div>
          </div>
          <SecuredNote className="mt-6" />
        </main>
      </div>
    </div>
  )
}

interface DocumentScreenProps {
  token: string
  session: SigningSession
  /** Reads the session again, for when the document is withheld (voided since). */
  refreshSession: () => Promise<SigningSession | null>
}

/** Signed (waiting on others) and completed: a summary above the document as it stands. */
export function DocumentScreen({ token, session, refreshSession }: DocumentScreenProps) {
  const headingRef = useFocusOnMount<HTMLHeadingElement>()
  const scrollRef = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(1)
  const completed = session.state === "completed"
  const downloadUrl = signingDocumentDownloadUrl(token)
  const waitingOn = session.parties.filter((party) => !party.isYou && party.status !== "signed")
  const title = <span className="font-semibold text-stone-800">{session.nda.title}</span>

  const summary = (
    <section className="mx-auto w-full max-w-2xl px-2 pt-3 sm:px-7 sm:pt-10">
      <div className="rounded-[1.75rem] bg-white p-5 shadow-xl shadow-stone-900/[0.05] ring-1 ring-stone-900/5 sm:p-8">
        <div className="flex items-start gap-4">
          <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
            <BadgeCheckIcon className="size-6" />
          </span>
          <div className="min-w-0">
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="font-display text-2xl leading-tight font-semibold tracking-tight text-balance break-words text-stone-900 outline-none"
            >
              {completed
                ? "Everyone has signed"
                : firstName(session.signer.name)
                  ? `Thanks, ${firstName(session.signer.name)}. You've signed.`
                  : "You've signed"}
            </h1>
            <p className="mt-2 text-[15px] leading-relaxed text-stone-600">
              {completed ? (
                <>
                  {title} is complete
                  {session.nda.completedAt ? ` as of ${formatDate(session.nda.completedAt)}` : ""}. A copy with the
                  certificate of completion has been emailed to everyone.
                </>
              ) : (
                <>
                  Your signature on {title} has been recorded.{" "}
                  {waitingOn.length > 0
                    ? `We're waiting on ${listNames(waitingOn.map((party) => party.name))}. `
                    : ""}
                  Once everyone has signed, a completed copy will be emailed to all parties.
                </>
              )}
            </p>
          </div>
        </div>
        <a
          href={downloadUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonClass(completed ? "primary" : "secondary", "mt-6 w-full sm:w-auto")}
        >
          <DownloadIcon aria-hidden />
          {completed ? "Download signed PDF" : "Download a copy"}
        </a>
        <section aria-labelledby="sign-summary-parties" className="mt-7 grid gap-2.5">
          <h2 id="sign-summary-parties" className="text-xs font-semibold tracking-wide text-stone-500 uppercase">
            Parties
          </h2>
          <PartyList parties={session.parties} />
        </section>
      </div>
      <h2 className="mt-8 px-1 text-xs font-semibold tracking-wide text-stone-500 uppercase sm:mt-10">
        {completed ? "Signed document" : "The document so far"}
      </h2>
    </section>
  )

  return (
    <div className="flex h-full flex-col">
      <SignHeader
        session={session}
        actions={
          <>
            <ZoomControls zoom={zoom} onZoom={setZoom} />
            <a
              href={downloadUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={completed ? "Download signed PDF" : "Download a copy"}
              className={buttonClass("secondary", "px-3 max-sm:size-11 max-sm:px-0")}
            >
              <DownloadIcon aria-hidden />
              <span className="max-sm:hidden">Download</span>
            </a>
          </>
        }
      />
      <DocumentPane
        token={token}
        version={session.documentVersion}
        label={`${session.nda.title}, ${completed ? "signed document" : "document"}`}
        zoom={zoom}
        scrollRef={scrollRef}
        onWithheld={() => void refreshSession()}
        leading={summary}
        trailing={<SecuredNote className="pb-[max(1.5rem,env(safe-area-inset-bottom))]" />}
      />
    </div>
  )
}
