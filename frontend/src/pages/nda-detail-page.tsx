import { useCallback } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useParams } from "@tanstack/react-router"
import { FileSignatureIcon } from "lucide-react"

import { AppLayout } from "@/components/app-layout"
import { EmptyState, ErrorState } from "@/components/list-states"
import { NdaPrepareView } from "@/components/ndas/nda-prepare-view"
import { NdaTrackingView } from "@/components/ndas/nda-tracking-view"
import { SiteHeader } from "@/components/site-header"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { getNda, type NdaDetail } from "@/lib/ndas"

/**
 * Contract for the two NDA workspaces. `onNdaChange` replaces the page's copy
 * with a fresher one returned by the API; `reload` refetches from scratch.
 * `reset` drops the page's copy, so the view unmounts and comes back built
 * from the server's latest (or the page shows the load error); it resolves
 * with that copy, or null if it couldn't be loaded.
 */
export interface NdaViewProps {
  nda: NdaDetail
  onNdaChange: (nda: NdaDetail) => void
  reload: () => Promise<void>
  reset: () => Promise<NdaDetail | null>
}

export default function NdaDetailPage() {
  const { id } = useParams({ from: "/ndas/$id" })
  const queryClient = useQueryClient()
  const queryKey = ["ndas", "detail", id] as const

  const ndaQuery = useQuery({
    queryKey,
    queryFn: () => getNda(id),
    // The editor copies signers and fields into local state when it mounts, so it must
    // never start from a cached copy (e.g. after "Edit Details" regenerated the document).
    gcTime: 0,
    staleTime: 0,
    // The tracking view polls on its own schedule and pauses while dialogs are open.
    refetchOnWindowFocus: false,
    retry: false,
  })
  const nda = ndaQuery.data ?? null
  const error = ndaQuery.error ? ndaQuery.error.message || "Failed to load NDA" : null
  const { refetch } = ndaQuery

  const reload = useCallback(async () => {
    await refetch()
  }, [refetch])

  const setNda = useCallback(
    (next: NdaDetail) => {
      const key = ["ndas", "detail", id]
      // A refresh still in flight was read before this change and would put
      // older data back when it lands. Cancelling reverts it synchronously.
      void queryClient.cancelQueries({ queryKey: key, exact: true })
      queryClient.setQueryData(key, next)
    },
    [queryClient, id]
  )

  const reset = useCallback(async () => {
    const key = ["ndas", "detail", id]
    await queryClient.resetQueries({ queryKey: key, exact: true })
    return queryClient.getQueryData<NdaDetail>(key) ?? null
  }, [queryClient, id])

  const breadcrumbs = [{ label: "NDAs", href: "/ndas" }, { label: nda?.title ?? "NDA" }]

  return (
    <AppLayout>
      <SiteHeader breadcrumbs={breadcrumbs} />
      {error && !nda ? (
        <main className="flex flex-1 items-center justify-center">
          {error === "NDA not found" ? (
            <EmptyState
              icon={FileSignatureIcon}
              title="NDA Not Found"
              description="It may have been deleted, or it belongs to another organization."
              action={
                <Button asChild variant="outline" size="sm">
                  <Link to="/ndas">Back to NDAs</Link>
                </Button>
              }
            />
          ) : (
            <ErrorState message={error} onRetry={() => void reload()} />
          )}
        </main>
      ) : !nda ? (
        <main className="flex flex-1 items-center justify-center">
          <Spinner className="size-5 text-muted-foreground" />
        </main>
      ) : nda.status === "draft" ? (
        // Drafts open in the editor: place fields, then send.
        <NdaPrepareView key={nda._id} nda={nda} onNdaChange={setNda} reload={reload} reset={reset} />
      ) : (
        <NdaTrackingView key={nda._id} nda={nda} onNdaChange={setNda} reload={reload} reset={reset} />
      )}
    </AppLayout>
  )
}
