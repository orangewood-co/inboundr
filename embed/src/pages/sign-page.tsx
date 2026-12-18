import { type ReactNode, useEffect, useLayoutEffect, useState } from "react"
import { CircleAlertIcon, RefreshCwIcon } from "lucide-react"

import { getSigningSession, SigningApiError, type SigningSession } from "@/lib/sign-api"
import { draftHasWork, EMPTY_DRAFT, type SigningDraft } from "@/components/sign/draft"
import { describeError, isSigningSession } from "@/components/sign/format"
import { loadPdfPages, prefetchSigningDocument } from "@/components/sign/pdf-loader"
import { SigningWorkspace } from "@/components/sign/signing-workspace"
import { DocumentScreen, StatusScreen } from "@/components/sign/status-screens"
import { applySignTheme, signTheme } from "@/components/sign/theme"
import { SecuredNote, SignButton, Spinner } from "@/components/sign/ui"
import { WelcomeStep } from "@/components/sign/welcome-step"
import "@/components/sign/sign.css"

export default function SignPage({ token }: { token: string }) {
  const [session, setSession] = useState<SigningSession | null>(null)
  const [loadError, setLoadError] = useState<{ message: string; invalidLink: boolean } | null>(null)
  const [attempt, setAttempt] = useState(0)
  // The signer's work lives here, above every screen, so nothing is lost when
  // the session is refreshed or a submit fails.
  const [draft, setDraft] = useState<SigningDraft>(EMPTY_DRAFT)

  useEffect(() => {
    let alive = true
    getSigningSession(token).then(
      (next) => {
        if (!alive) return
        if (isSigningSession(next)) setSession(next)
        else setLoadError({ message: "Something went wrong while opening this document. Please try again.", invalidLink: false })
      },
      (error: unknown) => {
        if (!alive) return
        setLoadError({
          message: describeError(error, "This signing link is not valid."),
          // A link the server does not recognise will not start working on a retry.
          invalidLink: error instanceof SigningApiError && error.status === 404,
        })
      }
    )
    return () => {
      alive = false
    }
  }, [token, attempt])

  useEffect(() => {
    if (!session) {
      document.title = "Review and sign"
      return
    }
    document.title = `${session.state === "completed" ? "Signed" : "Sign"}: ${session.nda.title}`
  }, [session])

  // Start downloading the renderer and the PDF while the signer reads the
  // welcome screen, so the document is there when they continue.
  const canViewDocument = session?.canViewDocument ?? false
  const documentVersion = session?.documentVersion
  useEffect(() => {
    if (!canViewDocument || !documentVersion) return
    prefetchSigningDocument(token, documentVersion).catch(() => undefined)
    loadPdfPages().catch(() => undefined)
  }, [canViewDocument, documentVersion, token])

  const unsavedWork = session?.state === "ready" && draftHasWork(draft)
  useEffect(() => {
    if (!unsavedWork) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [unsavedWork])

  const primaryColor = session?.organization.primaryColor ?? null
  useLayoutEffect(() => applySignTheme(signTheme(primaryColor)), [primaryColor])

  let content: ReactNode
  if (!session) {
    content = loadError ? (
      <LoadFailure
        message={loadError.message}
        invalidLink={loadError.invalidLink}
        onRetry={() => {
          setLoadError(null)
          setAttempt((value) => value + 1)
        }}
      />
    ) : (
      <div role="status" className="flex h-full flex-col items-center justify-center gap-3 text-sm font-medium text-stone-500">
        <Spinner className="size-6 text-stone-400" />
        Opening your document…
      </div>
    )
  } else if (session.state === "ready") {
    content = session.signer.consentAcceptedAt ? (
      <SigningWorkspace token={token} session={session} draft={draft} setDraft={setDraft} onSessionChange={setSession} />
    ) : (
      <WelcomeStep token={token} session={session} onSessionChange={setSession} />
    )
  } else if (session.state === "signed" || session.state === "completed") {
    content = <DocumentScreen token={token} session={session} />
  } else {
    content = <StatusScreen session={session} />
  }

  return <div className="h-full bg-stone-100 text-stone-900">{content}</div>
}

function LoadFailure({
  message,
  invalidLink,
  onRetry,
}: {
  message: string
  invalidLink: boolean
  onRetry: () => void
}) {
  return (
    <main className="flex h-full items-center justify-center overflow-y-auto px-4 py-8">
      <div className="w-full max-w-md">
        <div role="alert" className="rounded-[1.75rem] bg-white p-6 text-center shadow-xl shadow-stone-900/[0.06] ring-1 ring-stone-900/5 sm:p-8">
          <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-red-50 text-red-500">
            <CircleAlertIcon aria-hidden className="size-6" />
          </span>
          <h1 className="mt-5 font-display text-2xl font-semibold tracking-tight text-stone-900">
            {invalidLink ? "This signing link isn't valid" : "We couldn't open this document"}
          </h1>
          {invalidLink ? null : <p className="mt-2 text-[15px] leading-relaxed text-stone-600">{message}</p>}
          <p className="mt-2 text-sm leading-relaxed text-stone-500">
            {invalidLink
              ? "It may have been replaced by a newer one. If you opened it from an email, make sure you used the complete link from the most recent message, or ask the sender for a new one."
              : "If you opened this from an email, make sure you used the complete link, or ask the sender for a new one."}
          </p>
          {invalidLink ? null : (
            <SignButton variant="secondary" onClick={onRetry} className="mt-6 w-full sm:w-auto">
              <RefreshCwIcon aria-hidden />
              Try again
            </SignButton>
          )}
        </div>
        <SecuredNote className="mt-6" />
      </div>
    </main>
  )
}
