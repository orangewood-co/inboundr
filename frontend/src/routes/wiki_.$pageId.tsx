import { createFileRoute } from "@tanstack/react-router"

import { requireFeatureAndModuleAccess } from "@/lib/auth-guards"
import WikiPagePage from "@/pages/wiki-page-page"

export const Route = createFileRoute("/wiki_/$pageId")({
  validateSearch: (search: Record<string, unknown>): { comment?: string } =>
    typeof search.comment === "string" && /^[a-f\d]{24}$/i.test(search.comment) ? { comment: search.comment } : {},
  beforeLoad: () => requireFeatureAndModuleAccess("wiki", "wiki"),
  component: WikiPagePage,
})
