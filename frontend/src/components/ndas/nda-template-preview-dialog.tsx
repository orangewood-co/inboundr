import { useEffect, useState } from "react"
import { AlertCircleIcon } from "lucide-react"

import PdfViewer from "@/components/media-viewer/pdf-viewer"
import { errorMessage } from "@/components/ndas/nda-new-utils"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"

export interface NdaTemplatePreviewRequest {
  /** Template name, shown in the dialog and used as the download file name. */
  name: string
  load: () => Promise<Blob>
}

type PreviewState =
  | { status: "loading" }
  | { status: "ready"; url: string }
  | { status: "error"; message: string }

export function NdaTemplatePreviewDialog({
  request,
  onClose,
}: {
  request: NdaTemplatePreviewRequest | null
  onClose: () => void
}) {
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && onClose()}>
      {request ? <PreviewContent request={request} /> : null}
    </Dialog>
  )
}

function PreviewContent({ request }: { request: NdaTemplatePreviewRequest }) {
  const [state, setState] = useState<PreviewState>({ status: "loading" })
  const [attempt, setAttempt] = useState(0)
  const { load } = request

  useEffect(() => {
    let cancelled = false
    let objectUrl: string | null = null
    load()
      .then((blob) => {
        if (cancelled) return
        objectUrl = URL.createObjectURL(blob)
        setState({ status: "ready", url: objectUrl })
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ status: "error", message: errorMessage(err, "Couldn't generate the preview") })
      })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [load, attempt])

  return (
    <DialogContent className="gap-4 sm:max-w-4xl">
      <DialogHeader>
        <DialogTitle>Template Preview</DialogTitle>
        <DialogDescription>
          {request.name}. Placeholders appear as bracketed stand-ins until you create an NDA.
        </DialogDescription>
      </DialogHeader>
      {state.status === "ready" ? (
        <PdfViewer url={state.url} name={`${request.name}.pdf`} />
      ) : state.status === "error" ? (
        <div className="flex h-[50svh] flex-col items-center justify-center gap-3 rounded-lg border text-center">
          <AlertCircleIcon className="size-5 text-destructive" />
          <p className="max-w-sm text-sm text-destructive">{state.message}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setState({ status: "loading" })
              setAttempt((current) => current + 1)
            }}
          >
            Try Again
          </Button>
        </div>
      ) : (
        <div className="relative h-[70svh] overflow-hidden rounded-lg border bg-muted/40 p-4">
          <Skeleton className="mx-auto h-full max-w-2xl rounded-sm" />
          <span className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Spinner className="size-4" />
            Generating preview…
          </span>
        </div>
      )}
    </DialogContent>
  )
}
