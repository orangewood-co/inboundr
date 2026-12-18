import { queryOptions } from "@tanstack/react-query"

import { listNdaTemplates } from "@/lib/ndas"

export const NDA_TEMPLATES_QUERY_KEY = ["ndas", "templates"] as const

/** Shared by the create flow and the templates page so edits show up in both. */
export const ndaTemplatesQueryOptions = queryOptions({
  queryKey: NDA_TEMPLATES_QUERY_KEY,
  queryFn: listNdaTemplates,
  staleTime: 30_000,
})
