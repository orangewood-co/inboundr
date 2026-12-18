import * as React from "react"
import { SearchIcon } from "lucide-react"

import { RECORD_TYPE_ICONS } from "@/components/wiki/wiki-extensions"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { fetchGlobalSearch, type SearchGroupKey, type SearchResult } from "@/lib/search-api"
import { cn } from "@/lib/utils"
import { RECORD_TYPE_LABELS, type WikiRecordType } from "@/lib/wiki"

const GROUP_BY_TYPE: Record<WikiRecordType, SearchGroupKey> = {
  customer: "customers",
  project: "projects",
  employee: "employees",
  product: "products",
}

export interface RecordSelection {
  type: WikiRecordType
  id: string
  label: string
}

/**
 * Finds a customer / project / employee / product to reference from a page.
 * Uses the global search endpoint, which already applies each module's
 * access rules.
 */
export function WikiRecordPickerDialog({
  type,
  onOpenChange,
  onSelect,
}: {
  /** The record type to pick; null closes the dialog. */
  type: WikiRecordType | null
  onOpenChange: (open: boolean) => void
  onSelect: (record: RecordSelection) => void
}) {
  const [query, setQuery] = React.useState("")
  const [results, setResults] = React.useState<SearchResult[]>([])
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [activeIndex, setActiveIndex] = React.useState(0)

  React.useEffect(() => {
    if (!type) return
    setQuery("")
    setResults([])
    setError(null)
  }, [type])

  React.useEffect(() => {
    if (!type) return
    const trimmed = query.trim()
    if (trimmed.length < 2) {
      setResults([])
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    const timer = window.setTimeout(() => {
      fetchGlobalSearch(trimmed, 12, controller.signal)
        .then((response) => {
          setResults(response.results[GROUP_BY_TYPE[type]] ?? [])
          setActiveIndex(0)
          setError(null)
        })
        .catch((err) => {
          if (controller.signal.aborted) return
          setError(err instanceof Error ? err.message : "Search failed")
          setResults([])
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false)
        })
    }, 200)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [query, type])

  const label = type ? RECORD_TYPE_LABELS[type] : ""
  const Icon = type ? RECORD_TYPE_ICONS[type] : SearchIcon

  function choose(result: SearchResult | undefined) {
    if (!type || !result) return
    onSelect({ type, id: result.id, label: result.title })
  }

  return (
    <Dialog open={type !== null} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[70svh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader className="border-b px-5 py-4 pr-12">
          <DialogTitle>Link a {label}</DialogTitle>
          <DialogDescription>
            The page will show up under &ldquo;Mentioned in Wiki&rdquo; on that {label.toLowerCase()}.
          </DialogDescription>
        </DialogHeader>
        <div className="border-b px-5 py-3">
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault()
                  setActiveIndex((index) => Math.min(index + 1, Math.max(results.length - 1, 0)))
                } else if (event.key === "ArrowUp") {
                  event.preventDefault()
                  setActiveIndex((index) => Math.max(index - 1, 0))
                } else if (event.key === "Enter") {
                  event.preventDefault()
                  choose(results[activeIndex])
                }
              }}
              placeholder={`Search ${label.toLowerCase()}s...`}
              className="pl-8"
            />
          </div>
        </div>
        <div className="min-h-40 flex-1 overflow-y-auto p-2">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
              <Spinner className="size-4" />
              Searching...
            </div>
          ) : error ? (
            <p className="py-10 text-center text-sm text-destructive">{error}</p>
          ) : query.trim().length < 2 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Type at least 2 characters to search.
            </p>
          ) : results.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">No matches.</p>
          ) : (
            results.map((result, index) => (
              <button
                key={result.id}
                type="button"
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(result)}
                className={cn(
                  "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left",
                  index === activeIndex && "bg-muted"
                )}
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-background">
                  <Icon className="size-4 text-muted-foreground" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{result.title}</span>
                  {result.subtitle && (
                    <span className="block truncate text-xs text-muted-foreground">{result.subtitle}</span>
                  )}
                </span>
              </button>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
