import { createFileRoute } from "@tanstack/react-router"

import NdaTemplatesPage from "@/pages/nda-templates-page"

export const Route = createFileRoute("/ndas/templates")({
  component: NdaTemplatesPage,
})
