import { useEffect, useState } from "react"
import { AlertCircleIcon, LoaderIcon } from "lucide-react"

import { API_ORIGIN } from "@/lib/env"

type PublicWikiPage = {
  title: string
  icon: string | null
  /** Sanitized by the API: internal links are already reduced to text. */
  html: string
  lastEditedAt: string
}

function formatDate(value: string) {
  try {
    return new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })
  } catch {
    return ""
  }
}

/** A Wiki page opened through its public, read-only link. */
export default function WikiPublicPage({ token }: { token: string }) {
  const [page, setPage] = useState<PublicWikiPage | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`${API_ORIGIN}/api/v1/public/wiki/${encodeURIComponent(token)}`)
      .then(async (response) => {
        const data = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(data.error || "This link doesn't work anymore")
        return data as PublicWikiPage
      })
      .then((data) => {
        if (cancelled) return
        // Attachment links point at the API, which lives on its own origin.
        const html = data.html.replaceAll('href="/api/v1/public/wiki/', `href="${API_ORIGIN}/api/v1/public/wiki/`)
        setPage({ ...data, html })
        document.title = data.title.trim() || "Untitled"
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "This link doesn't work anymore")
      })
    return () => {
      cancelled = true
    }
  }, [token])

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="flex max-w-sm flex-col items-center gap-3 text-center">
          <AlertCircleIcon className="size-8 text-stone-400" />
          <p className="text-lg font-semibold text-stone-800">Page Not Available</p>
          <p className="text-sm text-stone-500">{error}. Ask the person who shared it for a new link.</p>
        </div>
      </div>
    )
  }

  if (!page) {
    return (
      <div className="flex h-full items-center justify-center">
        <LoaderIcon className="size-5 animate-spin text-stone-400" />
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto bg-white">
      <article className="mx-auto w-full max-w-3xl px-6 pb-24 pt-14 md:px-12">
        {page.icon && <div className="mb-3 text-5xl leading-none">{page.icon}</div>}
        <h1 className="text-3xl font-bold leading-tight tracking-tight text-stone-900 md:text-4xl">
          {page.title.trim() || "Untitled"}
        </h1>
        <p className="mb-8 mt-2 text-xs text-stone-500">Updated {formatDate(page.lastEditedAt)}</p>
        <div className="wiki-public-content" dangerouslySetInnerHTML={{ __html: page.html }} />
      </article>
    </div>
  )
}
