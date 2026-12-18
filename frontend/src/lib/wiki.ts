import { queryOptions } from "@tanstack/react-query"

import { API_ORIGIN } from "@/lib/env"
import { queryClient } from "@/lib/query-client"

const API_BASE = `${API_ORIGIN}/api/v1/wiki`

export type WikiRole = "viewer" | "editor" | "admin"
export type WikiSpaceKind = "team" | "personal"
export type WikiSpaceVisibility = "org" | "restricted"
export type WikiRecordType = "customer" | "project" | "employee" | "product"

export interface WikiSpaceMember {
  userId: string
  role: WikiRole
}

export interface WikiSpace {
  id: string
  kind: WikiSpaceKind
  name: string
  description: string | null
  icon: string | null
  visibility: WikiSpaceVisibility
  orgRole: "viewer" | "editor"
  members: WikiSpaceMember[]
  role: WikiRole
  createdByUserId: string
  createdAt: string
  updatedAt: string
}

export interface WikiPageSummary {
  id: string
  spaceId: string
  parentId: string | null
  title: string
  icon: string | null
  order: number
  lastEditedAt: string
  updatedByUserId: string
}

export interface WikiPage extends WikiPageSummary {
  contentHtml: string
  revision: number
  status: "active" | "trashed"
  createdByUserId: string
  createdAt: string
  updatedAt: string
}

export interface WikiUser {
  name: string
  email: string | null
  image: string | null
}

export type WikiUserDirectory = Record<string, WikiUser>

export interface WikiLinkedPage {
  title: string
  icon: string | null
  state: "active" | "trashed" | "restricted" | "missing"
}

export interface WikiNavigation {
  spaces: WikiSpace[]
  pages: WikiPageSummary[]
  favoritePageIds: string[]
  recentPageIds: string[]
}

export interface WikiPageDetail {
  page: WikiPage
  space: WikiSpace
  ancestors: Array<{ id: string; title: string; icon: string | null }>
  children: WikiPageSummary[]
  linkedPages: Record<string, WikiLinkedPage>
  isFavorite: boolean
  users: WikiUserDirectory
  trashed: { trashedAt: string; trashedByUserId: string | null } | null
}

export interface WikiPageReference extends WikiPageSummary {
  spaceName: string
  spaceIcon: string | null
  excerpt: string
}

export interface WikiSearchResult extends WikiPageSummary {
  spaceName: string
  spaceIcon: string | null
  matchedIn: "title" | "content"
  snippet: string
}

export interface WikiTrashedPage extends WikiPageSummary {
  spaceName: string
  spaceIcon: string | null
  trashedAt: string
  trashedByUserId: string | null
}

export interface WikiVersionSummary {
  id: string
  title: string
  icon: string | null
  revision: number
  reason: "edit" | "restore"
  authorUserId: string
  createdAt: string
  updatedAt: string
}

export interface WikiVersion {
  id: string
  title: string
  icon: string | null
  contentHtml: string
  revision: number
  authorUserId: string
  updatedAt: string
}

export interface WikiTemplate {
  id: string
  name: string
  description: string
  icon: string | null
  contentHtml: string
  builtIn: boolean
  canDelete: boolean
}

export interface WikiPresenceUser {
  userId: string
  editing: boolean
  name: string
  image: string | null
}

/** Any non-2xx response from the Wiki API. */
export class WikiApiError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

/** Thrown when a content save is based on a stale revision (HTTP 409). */
export class WikiConflictError extends Error {
  latest: WikiPage | null
  users: WikiUserDirectory

  constructor(latest: WikiPage | null, users: WikiUserDirectory) {
    super("This page was changed by someone else")
    this.latest = latest
    this.users = users
  }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  })
  const data = await response.json().catch(() => ({}))
  if (response.status === 409 && data?.conflict) {
    throw new WikiConflictError(data.page ?? null, data.users ?? {})
  }
  if (!response.ok) {
    throw new WikiApiError(data.error || `HTTP ${response.status}`, response.status)
  }
  return data as T
}

const json = (body: unknown): RequestInit => ({ body: JSON.stringify(body) })

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export const wikiKeys = {
  all: ["wiki"] as const,
  navigation: ["wiki", "navigation"] as const,
  page: (pageId: string) => ["wiki", "page", pageId] as const,
  backlinks: (pageId: string) => ["wiki", "backlinks", pageId] as const,
  versions: (pageId: string) => ["wiki", "versions", pageId] as const,
  trash: ["wiki", "trash"] as const,
  templates: ["wiki", "templates"] as const,
  references: (type: WikiRecordType, id: string) => ["wiki", "references", type, id] as const,
  search: (query: string) => ["wiki", "search", query] as const,
}

export const wikiNavigationQueryOptions = queryOptions({
  queryKey: wikiKeys.navigation,
  queryFn: () => api<WikiNavigation>("/navigation"),
  staleTime: 30_000,
})

/**
 * Saves still in flight per page (e.g. the flush when leaving a page). Loading
 * that page waits for them, so it never starts from a revision older than the
 * user's own last save.
 */
const pendingPageSaves = new Map<string, Promise<unknown>>()

export function trackPendingWikiSave(pageId: string, save: Promise<unknown>) {
  const settled = save.catch(() => {})
  pendingPageSaves.set(pageId, settled)
  void settled.then(() => {
    if (pendingPageSaves.get(pageId) === settled) pendingPageSaves.delete(pageId)
  })
}

export const wikiPageQueryOptions = (pageId: string) =>
  queryOptions({
    queryKey: wikiKeys.page(pageId),
    queryFn: async () => {
      await pendingPageSaves.get(pageId)
      return api<WikiPageDetail>(`/pages/${pageId}`)
    },
    // The open editor owns the content; never refetch it out from under the user.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    // Drop the detail as soon as the page closes: every open starts from the
    // server's current revision instead of a stale cached one.
    gcTime: 0,
    retry: (failureCount, error) =>
      !(error instanceof WikiApiError && error.status >= 400 && error.status < 500) && failureCount < 2,
  })

export const wikiBacklinksQueryOptions = (pageId: string) =>
  queryOptions({
    queryKey: wikiKeys.backlinks(pageId),
    queryFn: () => api<{ pages: WikiPageReference[] }>(`/pages/${pageId}/backlinks`),
  })

export const wikiVersionsQueryOptions = (pageId: string) =>
  queryOptions({
    queryKey: wikiKeys.versions(pageId),
    queryFn: () =>
      api<{ versions: WikiVersionSummary[]; users: WikiUserDirectory }>(`/pages/${pageId}/versions`),
  })

export const wikiTrashQueryOptions = queryOptions({
  queryKey: wikiKeys.trash,
  queryFn: () => api<{ pages: WikiTrashedPage[]; users: WikiUserDirectory }>("/trash"),
})

export const wikiTemplatesQueryOptions = queryOptions({
  queryKey: wikiKeys.templates,
  queryFn: () => api<{ templates: WikiTemplate[] }>("/templates"),
  staleTime: 5 * 60_000,
})

export const wikiReferencesQueryOptions = (type: WikiRecordType, id: string) =>
  queryOptions({
    queryKey: wikiKeys.references(type, id),
    queryFn: () =>
      api<{ pages: WikiPageReference[] }>(
        `/references?${new URLSearchParams({ type, id }).toString()}`
      ),
    staleTime: 60_000,
  })

export const wikiSearchQueryOptions = (query: string) =>
  queryOptions({
    queryKey: wikiKeys.search(query),
    queryFn: () =>
      api<{ pages: WikiSearchResult[] }>(
        `/search?${new URLSearchParams({ q: query, limit: "20" }).toString()}`
      ),
    staleTime: 10_000,
  })

export function searchWikiPages(query: string, limit = 8) {
  return api<{ pages: WikiSearchResult[] }>(
    `/search?${new URLSearchParams({ q: query, limit: String(limit) }).toString()}`
  )
}

export function invalidateWikiNavigation() {
  return queryClient.invalidateQueries({ queryKey: wikiKeys.navigation })
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export interface WikiSpacePayload {
  name?: string
  description?: string | null
  icon?: string | null
  visibility?: WikiSpaceVisibility
  orgRole?: "viewer" | "editor"
  members?: WikiSpaceMember[]
}

export function createWikiSpace(payload: WikiSpacePayload) {
  return api<{ space: WikiSpace }>("/spaces", { method: "POST", ...json(payload) })
}

export function updateWikiSpace(spaceId: string, payload: WikiSpacePayload) {
  return api<{ space: WikiSpace | null }>(`/spaces/${spaceId}`, { method: "PUT", ...json(payload) })
}

export function archiveWikiSpace(spaceId: string) {
  return api<{ archived: boolean }>(`/spaces/${spaceId}`, { method: "DELETE" })
}

export function createWikiPage(payload: {
  spaceId: string
  parentId?: string | null
  title?: string
  icon?: string | null
  templateId?: string
}) {
  return api<{ page: WikiPage }>("/pages", { method: "POST", ...json(payload) })
}

export function updateWikiPage(
  pageId: string,
  payload: {
    title?: string
    icon?: string | null
    contentHtml?: string
    baseRevision?: number
    force?: boolean
  },
  init?: Pick<RequestInit, "keepalive">
) {
  return api<{ page: WikiPage }>(`/pages/${pageId}`, { method: "PUT", ...json(payload), ...init })
}

export function moveWikiPage(
  pageId: string,
  payload: { spaceId: string; parentId: string | null; index?: number }
) {
  return api<{ moved: boolean }>(`/pages/${pageId}/move`, { method: "POST", ...json(payload) })
}

export function duplicateWikiPage(pageId: string) {
  return api<{ page: WikiPageSummary }>(`/pages/${pageId}/duplicate`, { method: "POST" })
}

export function trashWikiPage(pageId: string) {
  return api<{ trashed: boolean }>(`/pages/${pageId}/trash`, { method: "POST" })
}

export function restoreWikiPage(pageId: string) {
  return api<{ restored: boolean }>(`/pages/${pageId}/restore`, { method: "POST" })
}

export function deleteWikiPage(pageId: string) {
  return api<{ deleted: boolean }>(`/pages/${pageId}`, { method: "DELETE" })
}

export function getWikiVersion(pageId: string, versionId: string) {
  return api<{ version: WikiVersion }>(`/pages/${pageId}/versions/${versionId}`)
}

export function restoreWikiVersion(pageId: string, versionId: string) {
  return api<{ page: WikiPage }>(`/pages/${pageId}/versions/${versionId}/restore`, {
    method: "POST",
  })
}

export function setWikiFavorite(pageId: string, favorite: boolean) {
  return api<{ isFavorite: boolean }>(`/pages/${pageId}/favorite`, {
    method: favorite ? "PUT" : "DELETE",
  })
}

export function sendWikiPresence(pageId: string, editing: boolean) {
  return api<{ revision: number; others: WikiPresenceUser[] }>(`/pages/${pageId}/presence`, {
    method: "POST",
    ...json({ editing }),
  })
}

export function leaveWikiPresence(pageId: string) {
  return api<{ ok: boolean }>(`/pages/${pageId}/presence`, { method: "DELETE", keepalive: true })
}

export function createWikiTemplate(payload: { pageId: string; name: string; description?: string }) {
  return api<{ template: { id: string; name: string } }>("/templates", {
    method: "POST",
    ...json(payload),
  })
}

export function deleteWikiTemplate(templateId: string) {
  return api<{ deleted: boolean }>(`/templates/${templateId}`, { method: "DELETE" })
}

// ---------------------------------------------------------------------------
// Tree helpers
// ---------------------------------------------------------------------------

export interface WikiTreeNode extends WikiPageSummary {
  children: WikiTreeNode[]
}

/** Builds each space's page forest from the flat navigation list. */
export function buildWikiTree(pages: WikiPageSummary[]): Map<string, WikiTreeNode[]> {
  const nodes = new Map<string, WikiTreeNode>()
  for (const page of pages) nodes.set(page.id, { ...page, children: [] })

  const bySpace = new Map<string, WikiTreeNode[]>()
  for (const node of nodes.values()) {
    const parent = node.parentId ? nodes.get(node.parentId) : null
    if (parent) {
      parent.children.push(node)
    } else {
      const roots = bySpace.get(node.spaceId) ?? []
      roots.push(node)
      bySpace.set(node.spaceId, roots)
    }
  }

  const sort = (list: WikiTreeNode[]) => {
    list.sort((a, b) => a.order - b.order)
    for (const node of list) sort(node.children)
  }
  for (const roots of bySpace.values()) sort(roots)
  return bySpace
}

export function wikiPageTitle(page: { title: string } | null | undefined): string {
  return page?.title?.trim() || "Untitled"
}

export const RECORD_TYPE_LABELS: Record<WikiRecordType, string> = {
  customer: "Customer",
  project: "Project",
  employee: "Employee",
  product: "Product",
}

/** In-app destination for a record chip. */
export function recordUrl(type: WikiRecordType, id: string, label: string): string {
  switch (type) {
    case "customer":
      return `/customers/${id}`
    case "project":
      return `/projects/${id}`
    case "employee":
      return `/employees/${id}`
    case "product":
      return `/products?search=${encodeURIComponent(label)}`
  }
}
