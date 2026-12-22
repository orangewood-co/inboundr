import { lazy, Suspense } from "react"
import { CircleAlertIcon, LoaderCircleIcon, RefreshCwIcon } from "lucide-react"

import { ErrorBoundary } from "@/components/sign/error-boundary"
import { buttonClass } from "@/components/sign/styles"

// Everything here ships in the main bundle, so the signer sees something while
// the signing page loads and a way out if it never arrives. When a dynamic
// import fails Vite fires vite:preloadError and then rejects the import, which
// reaches the boundary below through React.lazy.
let chunkFailed = false
const SignPage = lazy(() =>
  import("./sign-page").catch((error: unknown) => {
    chunkFailed = true
    throw error
  })
)

/** `null` token: the link in the address bar could not be read. */
export function SignRoute({ token }: { token: string | null }) {
  return (
    <ErrorBoundary fallback={() => <StartFailure offline={chunkFailed} />}>
      <Suspense fallback={<Opening />}>
        <SignPage token={token} />
      </Suspense>
    </ErrorBoundary>
  )
}

/** Matches the signing page's own loading state, so the handover is seamless. */
function Opening() {
  return (
    <div className="h-full bg-stone-100 text-stone-900">
      <div role="status" className="flex h-full flex-col items-center justify-center gap-3 text-sm font-medium text-stone-500">
        <LoaderCircleIcon aria-hidden className="size-6 animate-spin text-stone-400 motion-reduce:animate-none" />
        Opening your document…
      </div>
    </div>
  )
}

function StartFailure({ offline }: { offline: boolean }) {
  return (
    <main className="flex h-full flex-col overflow-y-auto bg-stone-100 px-4 py-8 text-stone-900">
      <div
        role="alert"
        className="m-auto w-full max-w-md rounded-[1.75rem] bg-white p-6 text-center shadow-xl shadow-stone-900/[0.06] ring-1 ring-stone-900/5 sm:p-8"
      >
        <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-red-50 text-red-500">
          <CircleAlertIcon aria-hidden className="size-6" />
        </span>
        <h1 className="mt-5 font-display text-2xl font-semibold tracking-tight text-stone-900">
          {offline ? "This page didn't finish loading" : "Something went wrong"}
        </h1>
        <p className="mt-2 text-[15px] leading-relaxed text-stone-600">
          {offline
            ? "Part of the page couldn't be downloaded. Check your connection, then try again."
            : "This page ran into a problem. Reloading it usually fixes this."}
        </p>
        {/* A reload, not a re-render: a failed import is not retried in place, and after a new release the old files are gone. */}
        <button type="button" onClick={() => window.location.reload()} className={buttonClass("secondary", "mt-6 w-full sm:w-auto")}>
          <RefreshCwIcon aria-hidden />
          {offline ? "Try again" : "Reload page"}
        </button>
      </div>
    </main>
  )
}
