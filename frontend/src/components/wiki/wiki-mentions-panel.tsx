import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { FileTextIcon, NotebookTextIcon } from "lucide-react"

import { useEntitlements } from "@/lib/entitlements"
import { cn } from "@/lib/utils"
import { wikiPageTitle, wikiReferencesQueryOptions, type WikiRecordType } from "@/lib/wiki"

/**
 * "Mentioned in Wiki" card for record detail pages. Lists the Wiki pages (that
 * the viewer can read) which reference this record. Renders nothing when the
 * Wiki is unavailable or no page mentions the record.
 */
export function WikiMentionsPanel({
  type,
  id,
  className,
}: {
  type: WikiRecordType
  id: string | null | undefined
  className?: string
}) {
  const { hasFeature, hasModuleAccess } = useEntitlements()
  const enabled = Boolean(id) && hasFeature("wiki") && hasModuleAccess("wiki")
  const referencesQuery = useQuery({
    ...wikiReferencesQueryOptions(type, id ?? ""),
    enabled,
    retry: false,
  })
  const pages = referencesQuery.data?.pages ?? []

  if (!enabled || pages.length === 0) return null

  return (
    <div className={cn("rounded-xl border bg-card p-5", className)}>
      <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        <NotebookTextIcon className="size-3.5" />
        Mentioned in Wiki
      </p>
      <div className="mt-3 -mx-2 flex flex-col">
        {pages.map((page) => (
          <Link
            key={page.id}
            to="/wiki/$pageId"
            params={{ pageId: page.id }}
            className="flex min-w-0 items-start gap-2.5 rounded-md px-2 py-2 hover:bg-muted"
          >
            <span className="mt-0.5 w-5 shrink-0 text-center">
              {page.icon ?? <FileTextIcon className="mx-auto size-4 text-muted-foreground" />}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{wikiPageTitle(page)}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {page.spaceIcon ? `${page.spaceIcon} ` : ""}
                {page.spaceName}
                {page.excerpt ? ` · ${page.excerpt}` : ""}
              </span>
            </span>
          </Link>
        ))}
      </div>
    </div>
  )
}
