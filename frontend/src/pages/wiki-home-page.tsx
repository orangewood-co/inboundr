import { useMemo } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { formatDistanceToNow } from "date-fns"
import {
  ClockIcon,
  FileTextIcon,
  LayersIcon,
  LockIcon,
  PlusIcon,
  ShieldAlertIcon,
  StarIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react"
import { toast } from "sonner"

import { WikiShell, useWikiShell } from "@/components/wiki/wiki-shell"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  allNavigationPages,
  deleteWikiTemplate,
  wikiKeys,
  wikiPageTitle,
  wikiReviewQueryOptions,
  wikiTemplatesQueryOptions,
  type WikiPageSummary,
  type WikiSpace,
} from "@/lib/wiki"

function edited(value: string) {
  try {
    return formatDistanceToNow(new Date(value), { addSuffix: true })
  } catch {
    return ""
  }
}

function SectionTitle({ icon: Icon, children }: { icon: typeof ClockIcon; children: React.ReactNode }) {
  return (
    <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold text-muted-foreground">
      <Icon className="size-4" />
      {children}
    </h2>
  )
}

function PageCard({ page, space }: { page: WikiPageSummary; space: WikiSpace | undefined }) {
  return (
    <Link
      to="/wiki/$pageId"
      params={{ pageId: page.id }}
      className="group flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 transition-colors hover:border-foreground/20 hover:bg-muted/30"
    >
      <span className="text-2xl leading-none">{page.icon ?? <FileTextIcon className="size-6 text-muted-foreground/60" />}</span>
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{wikiPageTitle(page)}</p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">
          {space ? `${space.icon ? `${space.icon} ` : ""}${space.name} · ` : ""}
          {edited(page.lastEditedAt)}
        </p>
      </div>
    </Link>
  )
}

function SpaceCard({ space, pages }: { space: WikiSpace; pages: WikiPageSummary[] }) {
  const shell = useWikiShell()
  const visible = pages.slice(0, 6)
  return (
    <div className="flex min-w-0 flex-col rounded-xl border bg-card">
      <div className="flex items-start justify-between gap-2 border-b px-4 py-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 truncate text-sm font-semibold">
            <span>{space.icon ?? "📁"}</span>
            <span className="truncate">{space.name}</span>
          </p>
          <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
            {space.kind === "personal" ? (
              <>
                <LockIcon className="size-3" />
                Only you
              </>
            ) : space.visibility === "org" ? (
              <>
                <UsersIcon className="size-3" />
                Everyone in the organization
              </>
            ) : (
              <>
                <LockIcon className="size-3" />
                {space.members.length} {space.members.length === 1 ? "member" : "members"}
              </>
            )}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="shrink-0 text-muted-foreground"
          onClick={() => shell.openSpaceDialog(space)}
        >
          {space.role === "admin" ? "Settings" : "Details"}
        </Button>
      </div>
      <div className="flex flex-1 flex-col p-2">
        {visible.length === 0 ? (
          <p className="px-2 py-3 text-xs text-muted-foreground">No pages yet.</p>
        ) : (
          visible.map((page) => (
            <Link
              key={page.id}
              to="/wiki/$pageId"
              params={{ pageId: page.id }}
              className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted"
            >
              <span className="w-5 shrink-0 text-center">
                {page.icon ?? <FileTextIcon className="mx-auto size-4 text-muted-foreground" />}
              </span>
              <span className="truncate">{wikiPageTitle(page)}</span>
            </Link>
          ))
        )}
        {pages.length > visible.length && (
          <p className="px-2 py-1 text-xs text-muted-foreground">
            +{pages.length - visible.length} more in the sidebar
          </p>
        )}
        {space.role !== "viewer" && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-auto justify-start text-muted-foreground"
            onClick={() => shell.createPageIn(space.id, null)}
          >
            <PlusIcon />
            New Page
          </Button>
        )}
      </div>
    </div>
  )
}

/** Verified pages the user owns (or whose space they run) that expired or expire soon. */
function NeedsReview({ spacesById }: { spacesById: Map<string, WikiSpace> }) {
  const reviewQuery = useQuery(wikiReviewQueryOptions)
  const pages = reviewQuery.data?.pages ?? []
  if (pages.length === 0) return null

  return (
    <section>
      <SectionTitle icon={ShieldAlertIcon}>Needs Review</SectionTitle>
      <div className="divide-y rounded-xl border bg-card">
        {pages.map((page) => {
          const expiresAt = page.verification?.expiresAt
          const expired = page.verification?.state === "expired"
          const space = spacesById.get(page.spaceId)
          return (
            <Link
              key={page.id}
              to="/wiki/$pageId"
              params={{ pageId: page.id }}
              className="flex min-w-0 items-center gap-3 px-4 py-2.5 text-sm transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-muted/40"
            >
              <span className="w-5 shrink-0 text-center">
                {page.icon ?? <FileTextIcon className="mx-auto size-4 text-muted-foreground" />}
              </span>
              <span className="min-w-0 flex-1 truncate">{wikiPageTitle(page)}</span>
              {space && <span className="hidden truncate text-xs text-muted-foreground sm:block">{space.name}</span>}
              <span
                className={
                  expired
                    ? "shrink-0 rounded-full bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400"
                    : "shrink-0 text-xs text-muted-foreground"
                }
              >
                {expiresAt ? (expired ? `Expired ${edited(expiresAt)}` : `Expires ${edited(expiresAt)}`) : ""}
              </span>
            </Link>
          )
        })}
      </div>
    </section>
  )
}

function TemplateGallery() {
  const shell = useWikiShell()
  const queryClient = useQueryClient()
  const templatesQuery = useQuery(wikiTemplatesQueryOptions)
  const templates = templatesQuery.data?.templates ?? []
  if (templates.length === 0) return null

  const remove = async (templateId: string, name: string) => {
    if (!window.confirm(`Delete the "${name}" template?`)) return
    try {
      await deleteWikiTemplate(templateId)
      await queryClient.invalidateQueries({ queryKey: wikiKeys.templates })
      toast.success("Template deleted")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete the template")
    }
  }

  return (
    <section>
      <SectionTitle icon={LayersIcon}>Start from a Template</SectionTitle>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {templates.map((template) => (
          <div key={template.id} className="group relative">
            <button
              type="button"
              onClick={() => shell.createPageIn(null, null, template.id)}
              className="flex w-full items-start gap-3 rounded-xl border bg-card p-4 text-left transition-colors hover:border-foreground/20 hover:bg-muted/30"
            >
              <span className="text-2xl leading-none">{template.icon ?? "📄"}</span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{template.name}</span>
                <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                  {template.description || (template.builtIn ? "Built-in template" : "Saved by your team")}
                </span>
              </span>
            </button>
            {template.canDelete && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Delete ${template.name} template`}
                    className="absolute right-2 top-2 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                    onClick={() => void remove(template.id, template.name)}
                  >
                    <Trash2Icon />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Delete template</TooltipContent>
              </Tooltip>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}

function WikiHomeContent() {
  const shell = useWikiShell()
  const navigation = shell.navigation

  const pagesById = useMemo(
    () => new Map(allNavigationPages(navigation).map((page) => [page.id, page])),
    [navigation]
  )
  const spacesById = useMemo(
    () => new Map((navigation?.spaces ?? []).map((space) => [space.id, space])),
    [navigation?.spaces]
  )
  const rootPagesBySpace = useMemo(() => {
    const map = new Map<string, WikiPageSummary[]>()
    for (const page of navigation?.pages ?? []) {
      if (page.parentId) continue
      const list = map.get(page.spaceId) ?? []
      list.push(page)
      map.set(page.spaceId, list)
    }
    for (const list of map.values()) list.sort((a, b) => a.order - b.order)
    return map
  }, [navigation?.pages])

  if (!navigation) {
    return (
      <div className="mx-auto w-full max-w-5xl space-y-8 px-6 py-10">
        <Skeleton className="h-10 w-48" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-28 rounded-xl" />
          ))}
        </div>
      </div>
    )
  }

  const recents = navigation.recentPageIds
    .map((id) => pagesById.get(id))
    .filter((page): page is WikiPageSummary => Boolean(page))
    .slice(0, 8)
  const favorites = navigation.favoritePageIds
    .map((id) => pagesById.get(id))
    .filter((page): page is WikiPageSummary => Boolean(page))
  const hasPages = navigation.pages.length > 0

  return (
    <div className="mx-auto w-full max-w-5xl space-y-10 px-6 py-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Wiki</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Docs, SOPs and notes for your team, linked to the customers and projects they&apos;re about.
          </p>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={() => shell.openSpaceDialog(null)}>
            <LayersIcon />
            New Space
          </Button>
          <Button type="button" onClick={() => shell.createPageIn()}>
            <PlusIcon />
            New Page
          </Button>
        </div>
      </div>

      {!hasPages && (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-14 text-center">
          <FileTextIcon className="size-10 text-muted-foreground/40" />
          <p className="font-medium">No Pages Yet</p>
          <p className="max-w-md text-sm text-muted-foreground">
            Start a page in your private space, or create a team space to share docs. Pick a template below to
            get going faster.
          </p>
        </div>
      )}

      <NeedsReview spacesById={spacesById} />

      {recents.length > 0 && (
        <section>
          <SectionTitle icon={ClockIcon}>Recently Visited</SectionTitle>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {recents.map((page) => (
              <PageCard key={page.id} page={page} space={spacesById.get(page.spaceId)} />
            ))}
          </div>
        </section>
      )}

      {favorites.length > 0 && (
        <section>
          <SectionTitle icon={StarIcon}>Favorites</SectionTitle>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {favorites.map((page) => (
              <PageCard key={page.id} page={page} space={spacesById.get(page.spaceId)} />
            ))}
          </div>
        </section>
      )}

      <section>
        <SectionTitle icon={LayersIcon}>Spaces</SectionTitle>
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {navigation.spaces.map((space) => (
            <SpaceCard key={space.id} space={space} pages={rootPagesBySpace.get(space.id) ?? []} />
          ))}
        </div>
      </section>

      <TemplateGallery />
    </div>
  )
}

export default function WikiHomePage() {
  return (
    <WikiShell activePageId={null}>
      <WikiHomeContent />
    </WikiShell>
  )
}
