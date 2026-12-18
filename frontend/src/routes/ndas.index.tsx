import { createFileRoute } from "@tanstack/react-router"

import NdasPage from "@/pages/ndas-page"

export const Route = createFileRoute("/ndas/")({
  component: NdasPage,
})
