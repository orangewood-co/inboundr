import { type ReactNode, useCallback, useEffect, useLayoutEffect, useState } from "react"
import { CircleAlertIcon, RefreshCwIcon } from "lucide-react"

import { getSigningSession, onSigningLinkInvalid, SigningApiError, type SigningSession } from "@/lib/sign-api"
import { draftHasWork, EMPTY_DRAFT, type SigningDraft } from "@/components/sign/draft"
import { ErrorBoundary } from "@/components/sign/error-boundary"
import { describeError, isSigningSession } from "@/components/sign/format"
import { loadPdfPages, prefetchSigningDocument } from "@/components/sign/pdf-loader"
import { SigningWorkspace } from "@/components/sign/signing-workspace"
import { DocumentScreen, StatusScreen } from "@/components/sign/status-screens"
import { applySignTheme, signTheme } from "@/components/sign/theme"
import { SecuredNote, SignButton, Spinner } from "@/components/sign/ui"
import { WelcomeStep } from "@/components/sign/welcome-step"
import "@/components/sign/sign.css"

/** `token` is null when the link in the address bar could not be read. */
export default function SignPage({ token }: { token: string | null }) {
  if (token === null) {
    return (
      <div className="h-full bg-stone-100 text-stone-900">
        <LoadFailure message="" invalidLink onRetry={() => undefined} />
      </div>
    )
  }
  return <SigningSessionPage token={token} />
}

/** Whether a fresh copy of the session changes anything the signer sees. */
function sessionChanged(current: SigningSession, next: SigningSession): boolean {
  return (
    current.state !== next.state ||
    current.documentVersion !== next.documentVersion ||
    current.canViewDocument !== next.canViewDocument ||
    current.signer.consentAcceptedAt !== next.signer.consentAcceptedAt
  )
}

function SigningSessionPage({ token }: { token: string }) {
  const [session, setSession] = useState<SigningSession | null>(null)
  const [loadError, setLoadError] = useState<{ message: string; invalidLink: boolean } | null>(null)
  const [attempt, setAttempt] = useState(0)
  // The signer's work lives here, above every screen and inside no error
  // boundary, so nothing is lost when the session is refreshed, a submit
  // fails, or a screen below crashes and is mounted again.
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

  // Any 404 means this link no longer exists, typically because the sender
  // corrected the signer's email and a new link replaced it. Nothing on this
  // page can work after that, so the invalid-link screen replaces it.
  useEffect(
    () =>
      onSigningLinkInvalid(() => {
        setSession(null)
        setLoadError({ message: "", invalidLink: true })
      }),
    []
  )

  /**
   * Reads the session again after something suggests it moved on (a refused
   * or unanswered request, a withheld document). Resolves to the latest
   * session, or null when it could not be read.
   */
  const refreshSession = useCallback(async (): Promise<SigningSession | null> => {
    try {
      const next = await getSigningSession(token)
      if (!isSigningSession(next)) return null
      setSession((current) => (current && !sessionChanged(current, next) ? current : next))
      return next
    } catch {
      return null
    }
  }, [token])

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
      <SigningWorkspace
        token={token}
        session={session}
        draft={draft}
        setDraft={setDraft}
        onSessionChange={setSession}
        refreshSession={refreshSession}
      />
    ) : (
      <WelcomeStep token={token} session={session} onSessionChange={setSession} refreshSession={refreshSession} />
    )
  } else if (session.state === "signed" || session.state === "completed") {
    content = <DocumentScreen token={token} session={session} refreshSession={refreshSession} />
  } else {
    content = <StatusScreen session={session} />
  }

  return (
    <div className="h-full bg-stone-100 text-stone-900">
      <ErrorBoundary fallback={(retry) => <PageCrash keepsWork={unsavedWork} onRetry={retry} />}>{content}</ErrorBoundary>
    </div>
  )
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
    // Auto margins rather than flex centering: a card taller than a short
    // screen can still be scrolled to its top.
    <main className="flex h-full flex-col overflow-y-auto px-4 py-8">
      <div className="m-auto w-full max-w-md">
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

/** A screen below threw while rendering. The draft above it is untouched. */
function PageCrash({ keepsWork, onRetry }: { keepsWork: boolean; onRetry: () => void }) {
  return (
    <main className="flex h-full flex-col overflow-y-auto px-4 py-8">
      <div className="m-auto w-full max-w-md">
        <div role="alert" className="rounded-[1.75rem] bg-white p-6 text-center shadow-xl shadow-stone-900/[0.06] ring-1 ring-stone-900/5 sm:p-8">
          <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-red-50 text-red-500">
            <CircleAlertIcon aria-hidden className="size-6" />
          </span>
          <h1 className="mt-5 font-display text-2xl font-semibold tracking-tight text-stone-900">Something went wrong</h1>
          <p className="mt-2 text-[15px] leading-relaxed text-stone-600">
            {keepsWork
              ? "This page ran into a problem. What you've signed and filled in so far is still here, so try again first."
              : "This page ran into a problem. Try again, or reload the page."}
          </p>
          <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
            <SignButton onClick={onRetry}>
              <RefreshCwIcon aria-hidden />
              Try again
            </SignButton>
            <SignButton variant="secondary" onClick={() => window.location.reload()}>
              Reload page
            </SignButton>
          </div>
        </div>
        <SecuredNote className="mt-6" />
      </div>
    </main>
  )
}
