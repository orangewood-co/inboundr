import { useParams, useSearch } from "@tanstack/react-router"

import { WikiPageScreen } from "@/components/wiki/wiki-page-view"

export default function WikiPagePage() {
  const { pageId } = useParams({ from: "/wiki_/$pageId" })
  const { comment } = useSearch({ from: "/wiki_/$pageId" })
  // Keyed so every page gets fresh editor and save state.
  return <WikiPageScreen key={pageId} pageId={pageId} commentId={comment ?? null} />
}
