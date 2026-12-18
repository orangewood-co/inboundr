import { createFileRoute } from "@tanstack/react-router"

import NdaNewPage from "@/pages/nda-new-page"

export const Route = createFileRoute("/ndas/new")({
  // `edit` reopens a template-based draft so its agreement details can change.
  validateSearch: (search: Record<string, unknown>): { edit?: string } => ({
    edit: typeof search.edit === "string" && search.edit ? search.edit : undefined,
  }),
  component: NdaNewPage,
})
