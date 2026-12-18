import { createFileRoute } from "@tanstack/react-router"

import NdaDetailPage from "@/pages/nda-detail-page"

export const Route = createFileRoute("/ndas/$id")({
  component: NdaDetailPage,
})
