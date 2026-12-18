import { createFileRoute } from "@tanstack/react-router"

import { requireFeatureAndModuleAccess } from "@/lib/auth-guards"
import WikiPagePage from "@/pages/wiki-page-page"

export const Route = createFileRoute("/wiki_/$pageId")({
  beforeLoad: () => requireFeatureAndModuleAccess("wiki", "wiki"),
  component: WikiPagePage,
})
