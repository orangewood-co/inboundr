import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { FileTextIcon, LinkIcon, PlusIcon, SparklesIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  wikiBacklinksQueryOptions,
  wikiPageTitle,
  wikiTemplatesQueryOptions,
  type WikiPageSummary,
  type WikiTemplate,
} from "@/lib/wiki"

export function WikiChildPages({
  pages,
  canEdit,
  onAdd,
}: {
  pages: WikiPageSummary[]
  canEdit: boolean
  onAdd: () => void
}) {
  if (pages.length === 0 && !canEdit) return null
  return (
    <section className="mt-12">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Pages Inside</h2>
        {canEdit && (
          <Button type="button" variant="ghost" size="xs" onClick={onAdd}>
            <PlusIcon />
            Add Sub-page
          </Button>
        )}
      </div>
      {pages.length === 0 ? (
        <p className="text-sm text-muted-foreground">No sub-pages yet.</p>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {pages.map((page) => (
            <Link
              key={page.id}
              to="/wiki/$pageId"
              params={{ pageId: page.id }}
              className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors hover:bg-muted/50"
            >
              <span className="flex size-5 shrink-0 items-center justify-center">
                {page.icon ?? <FileTextIcon className="size-4 text-muted-foreground" />}
              </span>
              <span className="truncate">{wikiPageTitle(page)}</span>
            </Link>
          ))}
        </div>
      )}
    </section>
  )
}

export function WikiBacklinks({ pageId }: { pageId: string }) {
  const backlinksQuery = useQuery(wikiBacklinksQueryOptions(pageId))
  const pages = backlinksQuery.data?.pages ?? []
  if (pages.length === 0) return null

  return (
    <section className="mt-10">
      <h2 className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        <LinkIcon className="size-3.5" />
        Linked From {pages.length} {pages.length === 1 ? "Page" : "Pages"}
      </h2>
      <div className="divide-y rounded-lg border">
        {pages.map((page) => (
          <Link
            key={page.id}
            to="/wiki/$pageId"
            params={{ pageId: page.id }}
            className="flex items-start gap-3 px-3 py-2.5 transition-colors hover:bg-muted/40"
          >
            <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center text-sm">
              {page.icon ?? <FileTextIcon className="size-4 text-muted-foreground" />}
            </span>
            <span className="min-w-0 flex-1">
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
    </section>
  )
}

/** Shown on an empty page: one click fills it from a template. */
export function WikiTemplateStarter({ onApply }: { onApply: (template: WikiTemplate) => void }) {
  const templatesQuery = useQuery(wikiTemplatesQueryOptions)
  const templates = templatesQuery.data?.templates ?? []
  if (templates.length === 0) return null

  return (
    <div className="mt-6 rounded-xl border border-dashed p-4">
      <p className="mb-3 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <SparklesIcon className="size-3.5" />
        Start with a template, or just start typing
      </p>
      <div className="flex flex-wrap gap-2">
        {templates.map((template) => (
          <Button
            key={template.id}
            type="button"
            variant="outline"
            size="sm"
            title={template.description}
            onClick={() => onApply(template)}
          >
            <span>{template.icon ?? "📄"}</span>
            {template.name}
          </Button>
        ))}
      </div>
    </div>
  )
}
