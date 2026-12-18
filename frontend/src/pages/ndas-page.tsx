import { type ReactNode, useEffect, useState } from "react"
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import { FileSignatureIcon, FileTextIcon, PlusIcon, SearchIcon, SearchXIcon, XIcon } from "lucide-react"
import { toast } from "sonner"

import { AppLayout } from "@/components/app-layout"
import { EmptyState, ErrorState, ListSkeleton } from "@/components/list-states"
import { NdaListDeleteDialog, NdaListVoidDialog } from "@/components/ndas/nda-list-dialogs"
import { NdaListTable, type NdaListAction } from "@/components/ndas/nda-list-table"
import { errorMessage } from "@/components/ndas/nda-new-utils"
import { PageHeader } from "@/components/page-header"
import { SiteHeader } from "@/components/site-header"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { formatNumber } from "@/lib/format"
import {
  deleteNda,
  downloadNdaDocument,
  duplicateNda,
  listNdas,
  remindNda,
  restoreNda,
  type NdaStatus,
  type NdaSummary,
} from "@/lib/ndas"
import { cn } from "@/lib/utils"

const PAGE_LIMIT = 20
const SEARCH_DEBOUNCE_MS = 300
const NDA_LIST_QUERY_KEY = ["ndas", "list"] as const

type StatusFilter = "all" | NdaStatus | "archived"

const STATUS_FILTERS: Array<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "draft", label: "Draft" },
  { value: "sent", label: "Out for Signature" },
  { value: "completed", label: "Completed" },
  { value: "declined", label: "Declined" },
  { value: "voided", label: "Voided" },
  { value: "expired", label: "Expired" },
  { value: "archived", label: "Archived" },
]

const EMPTY_FILTER_COPY: Record<StatusFilter, string> = {
  all: "No NDAs Found",
  draft: "No Drafts",
  sent: "Nothing Is Out for Signature",
  completed: "No Completed NDAs",
  declined: "No Declined NDAs",
  voided: "No Voided NDAs",
  expired: "No Expired NDAs",
  archived: "No Archived NDAs",
}

export default function NdasPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<StatusFilter>("all")
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState("")
  // The page belongs to one status + search combination; changing either starts again at page 1.
  const filterKey = JSON.stringify([status, query])
  const [pageState, setPageState] = useState({ filterKey, page: 1 })
  const page = pageState.filterKey === filterKey ? pageState.page : 1
  const setPage = (next: number) => setPageState({ filterKey, page: next })
  // Several rows can be mid-action at once; each clears only its own id.
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set())
  const [voidTarget, setVoidTarget] = useState<NdaSummary | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<NdaSummary | null>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [search])

  const listQuery = useQuery({
    queryKey: [...NDA_LIST_QUERY_KEY, { status, query, page }],
    // React Query aborts the signal when the key changes, cancelling stale searches.
    queryFn: ({ signal }) => listNdas({ status, q: query, page, limit: PAGE_LIMIT }, signal),
    placeholderData: keepPreviousData,
    staleTime: 0,
  })
  const data = listQuery.data
  const counts = data?.counts
  const totalPages = Math.max(1, data?.totalPages ?? 1)

  // Removing the last row on the last page leaves an empty page behind; step back.
  if (data && !listQuery.isPlaceholderData && page > 1 && data.ndas.length === 0 && page > totalPages) {
    setPage(totalPages)
  }

  const isBrandNew =
    Boolean(data) && !query && !listQuery.isPlaceholderData && (counts?.all ?? 0) === 0 && (counts?.archived ?? 0) === 0

  function refresh() {
    return queryClient.invalidateQueries({ queryKey: NDA_LIST_QUERY_KEY })
  }

  function clearFilters() {
    setSearch("")
    setQuery("")
    setStatus("all")
  }

  async function runBusy(nda: NdaSummary, fallbackError: string, task: () => Promise<void>) {
    setBusyIds((current) => new Set(current).add(nda._id))
    try {
      await task()
    } catch (err) {
      toast.error(errorMessage(err, fallbackError))
    } finally {
      setBusyIds((current) => {
        const next = new Set(current)
        next.delete(nda._id)
        return next
      })
    }
  }

  function restore(nda: NdaSummary) {
    void runBusy(nda, "Couldn't restore the NDA", async () => {
      await restoreNda(nda._id)
      toast.success(`${nda.reference} restored`)
      await refresh()
    })
  }

  function handleAction(nda: NdaSummary, action: NdaListAction) {
    switch (action) {
      case "void":
        setVoidTarget(nda)
        return
      case "delete":
        setDeleteTarget(nda)
        return
      case "restore":
        restore(nda)
        return
      case "duplicate":
        void runBusy(nda, "Couldn't duplicate the NDA", async () => {
          const copy = await duplicateNda(nda._id)
          toast.success(`Duplicated as ${copy.reference}`, {
            action: {
              label: "Open",
              onClick: () => void navigate({ to: "/ndas/$id", params: { id: copy._id } }),
            },
          })
          await refresh()
        })
        return
      case "download":
        void runBusy(nda, "Couldn't download the signed copy", async () => {
          await downloadNdaDocument(nda._id, "signed", `${nda.reference} - signed.pdf`)
          toast.success("Signed copy downloaded")
        })
        return
      case "remind":
        void runBusy(nda, "Couldn't send the reminder", async () => {
          const { reminded } = await remindNda(nda._id)
          if (reminded === 0) {
            toast.info("Nobody is waiting to sign right now")
          } else {
            toast.success(reminded === 1 ? "Reminder sent to 1 signer" : `Reminder sent to ${reminded} signers`)
          }
          await refresh()
        })
        return
      case "archive":
        void runBusy(nda, "Couldn't archive the NDA", async () => {
          const { result } = await deleteNda(nda._id)
          if (result === "archived") {
            toast.success(`${nda.reference} archived`, {
              action: { label: "Undo", onClick: () => restore(nda) },
            })
          } else {
            toast.success("NDA deleted")
          }
          await refresh()
        })
        return
    }
  }

  const newNdaButton = (
    <Button asChild>
      <Link to="/ndas/new" search={{ edit: undefined }}>
        <PlusIcon />
        New NDA
      </Link>
    </Button>
  )

  let content: ReactNode
  if (listQuery.isPending) {
    content = <ListSkeleton rows={6} columns={5} />
  } else if (listQuery.isError && !data) {
    content = (
      <ErrorState
        message={errorMessage(listQuery.error, "Couldn't load NDAs")}
        onRetry={() => void listQuery.refetch()}
        className="py-12"
      />
    )
  } else if (!data || data.ndas.length === 0) {
    const filtered = Boolean(query) || status !== "all"
    content = (
      <EmptyState
        icon={SearchXIcon}
        title={query ? "No Matching NDAs" : EMPTY_FILTER_COPY[status]}
        description={
          query
            ? `Nothing matches "${query}"${status !== "all" ? " in this view" : ""}. Try a different search.`
            : status === "archived"
              ? "Completed, declined, voided and expired NDAs you archive appear here."
              : "NDAs in this status will appear here."
        }
        action={
          filtered ? (
            <Button variant="outline" size="sm" onClick={clearFilters}>
              Clear Filters
            </Button>
          ) : undefined
        }
      />
    )
  } else {
    content = (
      <NdaListTable
        ndas={data.ndas}
        busyIds={busyIds}
        dimmed={listQuery.isPlaceholderData}
        onAction={handleAction}
      />
    )
  }

  return (
    <AppLayout>
      <SiteHeader breadcrumbs={[{ label: "NDAs" }]} />
      <main className="flex-1 overflow-auto">
        <div className="mx-auto max-w-6xl p-6 lg:p-8">
          <PageHeader
            title="NDAs"
            description="Send non-disclosure agreements for e-signature and track every signature."
            actions={
              <>
                <Button variant="outline" asChild>
                  <Link to="/ndas/templates">
                    <FileTextIcon />
                    Templates
                  </Link>
                </Button>
                {newNdaButton}
              </>
            }
          />

          {isBrandNew ? (
            <div className="mt-6 rounded-xl border border-dashed">
              <EmptyState
                icon={FileSignatureIcon}
                title="No NDAs Yet"
                description="Create an NDA from a template or upload your own PDF, send it for e-signature, and everyone gets a signed copy with an audit certificate."
                action={<div className="mt-2">{newNdaButton}</div>}
                className="py-16"
              />
            </div>
          ) : (
            <div className="mt-6 overflow-hidden rounded-xl border bg-card">
              <div className="flex flex-col gap-3 border-b p-3 lg:flex-row lg:items-center lg:justify-between">
                <div
                  role="group"
                  aria-label="Filter by status"
                  className="-mx-1 flex items-center gap-1 overflow-x-auto px-1"
                >
                  {STATUS_FILTERS.map((filter) => {
                    const active = status === filter.value
                    const count = counts?.[filter.value]
                    return (
                      <button
                        key={filter.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setStatus(filter.value)}
                        className={cn(
                          "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                          active
                            ? "bg-foreground text-background"
                            : "text-muted-foreground hover:bg-muted hover:text-foreground"
                        )}
                      >
                        {filter.label}
                        {count !== undefined ? (
                          <span
                            className={cn(
                              "text-[11px] tabular-nums",
                              active ? "text-background/70" : "text-muted-foreground"
                            )}
                          >
                            {formatNumber(count)}
                          </span>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
                <div className="relative lg:w-72 lg:shrink-0">
                  <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Search title, reference, counterparty or signer"
                    aria-label="Search NDAs"
                    className="pr-8 pl-8 [&::-webkit-search-cancel-button]:hidden"
                  />
                  {listQuery.isFetching && !listQuery.isPending ? (
                    <Spinner className="absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  ) : search ? (
                    <button
                      type="button"
                      onClick={() => setSearch("")}
                      aria-label="Clear search"
                      className="absolute top-1/2 right-2 flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  ) : null}
                </div>
              </div>

              {listQuery.isError && data ? (
                <div className="flex items-center justify-between gap-3 border-b bg-destructive/5 px-4 py-2 text-xs text-destructive">
                  <span>{errorMessage(listQuery.error, "Couldn't refresh the list")}</span>
                  <Button variant="ghost" size="xs" onClick={() => void listQuery.refetch()}>
                    Try Again
                  </Button>
                </div>
              ) : null}

              {content}

              {data && data.total > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
                  <p className="text-sm text-muted-foreground">
                    {formatNumber(data.total)} {data.total === 1 ? "NDA" : "NDAs"}
                    {totalPages > 1 ? (
                      <>
                        {" "}
                        · Page <span className="font-medium text-foreground">{page}</span> of{" "}
                        <span className="font-medium text-foreground">{totalPages}</span>
                      </>
                    ) : null}
                  </p>
                  {totalPages > 1 ? (
                    <div className="flex gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setPage(Math.max(1, page - 1))}
                        disabled={page <= 1 || listQuery.isPlaceholderData}
                      >
                        Previous
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setPage(Math.min(totalPages, page + 1))}
                        disabled={page >= totalPages || listQuery.isPlaceholderData}
                      >
                        Next
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}
        </div>
      </main>

      <NdaListVoidDialog nda={voidTarget} onClose={() => setVoidTarget(null)} onDone={() => void refresh()} />
      <NdaListDeleteDialog nda={deleteTarget} onClose={() => setDeleteTarget(null)} onDone={() => void refresh()} />
    </AppLayout>
  )
}
