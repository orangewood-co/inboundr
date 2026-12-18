import { makeAssistantToolUI } from "@assistant-ui/react"
import { Link } from "@tanstack/react-router"
import { FileTextIcon, LibraryIcon, NotebookTextIcon } from "lucide-react"

import { Spinner } from "@/components/ui/spinner"

type KnowledgeMatch = {
  fileName: string
  nodeId: string
  score: number
  snippet: string
}

type SearchKnowledgeBaseResult = {
  query: string
  matchCount: number
  matches: KnowledgeMatch[]
}

function ToolPendingCard({ label }: { label: string }) {
  return (
    <div className="flex w-full max-w-md items-center gap-2.5 rounded-xl border bg-card px-3 py-2.5 shadow-sm">
      <Spinner className="size-4 text-muted-foreground" />
      <span className="text-sm text-muted-foreground">{label}</span>
    </div>
  )
}

function SearchKnowledgeBaseResults({
  result,
}: {
  result: SearchKnowledgeBaseResult
}) {
  if (result.matches.length === 0) {
    return (
      <div className="flex w-full max-w-md items-center gap-2 rounded-xl border border-dashed px-3 py-2.5 text-sm text-muted-foreground">
        <LibraryIcon className="size-4 shrink-0" />
        No matching documents in your chat context.
      </div>
    )
  }

  return (
    <div className="w-full max-w-xl overflow-hidden rounded-xl border bg-card shadow-sm">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <LibraryIcon className="size-4 text-muted-foreground" />
        <span className="text-sm font-semibold">Document Sources</span>
        <span className="ml-auto rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary tabular-nums">
          {result.matches.length}
        </span>
      </div>
      <ul className="divide-y">
        {result.matches.map((match, index) => (
          <li key={`${match.nodeId}-${index}`} className="px-3 py-3">
            <div className="flex items-center gap-2">
              <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate text-sm font-medium" title={match.fileName}>
                {match.fileName}
              </span>
              <span className="ml-auto shrink-0 text-[10px] text-muted-foreground tabular-nums">
                {Math.round(match.score * 100)}%
              </span>
            </div>
            <p className="mt-1.5 line-clamp-3 text-xs text-muted-foreground">
              {match.snippet}
            </p>
          </li>
        ))}
      </ul>
    </div>
  )
}

const SearchKnowledgeBaseToolUI = makeAssistantToolUI<
  Record<string, unknown>,
  SearchKnowledgeBaseResult
>({
  toolName: "searchKnowledgeBase",
  render: ({ result, status }) => {
    if (status.type === "running")
      return <ToolPendingCard label="Searching your documents..." />
    if (!result) return null
    return <SearchKnowledgeBaseResults result={result} />
  },
})

type WikiMatch = {
  pageId: string
  title: string
  url: string
  score: number
  snippet: string
}

type SearchWikiResult = {
  query: string
  matchCount: number
  matches: WikiMatch[]
  unavailable?: boolean
}

function SearchWikiResults({ result }: { result: SearchWikiResult }) {
  // Several chunks of one page can match; show each page once (best match first).
  const pages = (result.matches ?? []).filter(
    (match, index, all) => all.findIndex((entry) => entry.pageId === match.pageId) === index
  )

  if (pages.length === 0) {
    return (
      <div className="flex w-full max-w-md items-center gap-2 rounded-xl border border-dashed px-3 py-2.5 text-sm text-muted-foreground">
        <NotebookTextIcon className="size-4 shrink-0" />
        {result.unavailable ? "The Wiki isn't available for your account." : "No matching Wiki pages."}
      </div>
    )
  }

  return (
    <div className="w-full max-w-xl overflow-hidden rounded-xl border bg-card shadow-sm">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <NotebookTextIcon className="size-4 text-muted-foreground" />
        <span className="text-sm font-semibold">Wiki Sources</span>
        <span className="ml-auto rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary tabular-nums">
          {pages.length}
        </span>
      </div>
      <ul className="divide-y">
        {pages.map((match) => (
          <li key={match.pageId}>
            <Link
              to="/wiki/$pageId"
              params={{ pageId: match.pageId }}
              className="block px-3 py-3 transition-colors hover:bg-muted/50"
            >
              <div className="flex items-center gap-2">
                <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate text-sm font-medium" title={match.title}>
                  {match.title || "Untitled"}
                </span>
              </div>
              <p className="mt-1.5 line-clamp-2 text-xs text-muted-foreground">{match.snippet}</p>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

const SearchWikiToolUI = makeAssistantToolUI<Record<string, unknown>, SearchWikiResult>({
  toolName: "searchWiki",
  render: ({ result, status }) => {
    if (status.type === "running") return <ToolPendingCard label="Searching the Wiki..." />
    if (!result) return null
    return <SearchWikiResults result={result} />
  },
})

export function KnowledgeToolUIs() {
  return (
    <>
      <SearchKnowledgeBaseToolUI />
      <SearchWikiToolUI />
    </>
  )
}
