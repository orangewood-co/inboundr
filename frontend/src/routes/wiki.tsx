import { createFileRoute } from "@tanstack/react-router"

import { requireFeatureAndModuleAccess } from "@/lib/auth-guards"
import WikiHomePage from "@/pages/wiki-home-page"

export const Route = createFileRoute("/wiki")({
  beforeLoad: () => requireFeatureAndModuleAccess("wiki", "wiki"),
  component: WikiHomePage,
})
