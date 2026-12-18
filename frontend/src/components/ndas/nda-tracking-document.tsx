import { lazy, Suspense, useEffect, useMemo, useState } from "react"
import { AlertTriangleIcon, BadgeCheckIcon, FileTextIcon } from "lucide-react"

import { ErrorState } from "@/components/list-states"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { fetchNdaDocument, type NdaDetail } from "@/lib/ndas"

import { errorMessage, pendingFieldOverlays, plural } from "./nda-tracking-utils"

const NdaTrackingPdf = lazy(() => import("./nda-tracking-pdf"))

interface LoadedDocument {
  /** The request this result belongs to; differs from the live key while a refetch runs. */
  key: string | null
  url: string | null
  error: string | null
}

function documentCaption(nda: NdaDetail): { heading: string; caption: string } {
  switch (nda.status) {
    case "completed":
      return {
        heading: "Signed Copy",
        caption: "Certified copy with the certificate of completion at the end",
      }
    case "sent":
      return {
        heading: "Current Copy",
        caption:
          nda.signedCount > 0
            ? `Includes the ${plural(nda.signedCount, "signature")} collected so far; dashed boxes are still unsigned`
            : "No one has signed yet; dashed boxes show where each signer signs",
      }
    case "declined":
      return { heading: "Document", caption: "Signatures collected before it was declined" }
    case "voided":
      return { heading: "Document", caption: "Signatures collected before it was voided" }
    case "expired":
      return { heading: "Document", caption: "Signatures collected before it expired" }
    default:
      return { heading: "Document", caption: "" }
  }
}

export function NdaTrackingDocument({ nda }: { nda: NdaDetail }) {
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<LoadedDocument>({ key: null, url: null, error: null })

  // The rendered PDF only changes when a signature lands or the status moves on.
  const requestKey = `${nda._id}:${nda.status}:${nda.signedCount}:${attempt}`
  const ndaId = nda._id

  useEffect(() => {
    const controller = new AbortController()
    fetchNdaDocument(ndaId, "current", controller.signal).then(
      (blob) => {
        if (controller.signal.aborted) return
        setLoaded({ key: requestKey, url: URL.createObjectURL(blob), error: null })
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        // Keep showing the last good copy; the toolbar offers a retry.
        setLoaded((previous) => ({
          key: requestKey,
          url: previous.url,
          error: errorMessage(error, "Failed to load the document"),
        }))
      }
    )
    return () => controller.abort()
  }, [ndaId, requestKey])

  const url = loaded.url
  useEffect(() => {
    if (!url) return
    return () => URL.revokeObjectURL(url)
  }, [url])

  const overlays = useMemo(() => pendingFieldOverlays(nda), [nda])
  const isCurrent = loaded.key === requestKey
  const error = isCurrent ? loaded.error : null
  const refreshing = !isCurrent && url !== null
  const retry = () => setAttempt((current) => current + 1)
  const { heading, caption } = documentCaption(nda)
  const HeadingIcon = nda.status === "completed" ? BadgeCheckIcon : FileTextIcon

  return (
    <section aria-label="Document" className="flex min-h-0 flex-1 flex-col bg-muted/40">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b bg-background px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <HeadingIcon
            className={
              nda.status === "completed"
                ? "size-4 shrink-0 text-success"
                : "size-4 shrink-0 text-muted-foreground"
            }
          />
          <h2 className="shrink-0 text-sm font-semibold">{heading}</h2>
          {caption ? <p className="min-w-0 truncate text-xs text-muted-foreground" title={caption}>{caption}</p> : null}
        </div>
        {refreshing ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <Spinner aria-hidden className="size-3.5" />
            Loading the latest copy
          </span>
        ) : error && url ? (
          <span className="inline-flex items-center gap-2 text-xs text-warning">
            <AlertTriangleIcon className="size-3.5" />
            Couldn&apos;t load the latest copy
            <Button variant="outline" size="xs" onClick={retry}>
              Retry
            </Button>
          </span>
        ) : null}
      </div>

      {url ? (
        <Suspense fallback={<DocumentLoading />}>
          <NdaTrackingPdf
            url={url}
            documentPageCount={nda.document.pageCount || nda.pageCount}
            certified={nda.status === "completed"}
            overlays={overlays}
            onRetry={retry}
          />
        </Suspense>
      ) : error ? (
        <div className="flex flex-1 items-center justify-center">
          <ErrorState message={error} onRetry={retry} />
        </div>
      ) : (
        <DocumentLoading />
      )}
    </section>
  )
}

function DocumentLoading() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
      <Spinner aria-hidden className="size-5" />
      Loading the document…
    </div>
  )
}
