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
  /** Editors may turn on public links for pages here. */
  allowPublicLinks: boolean
  role: WikiRole
  createdByUserId: string
  createdAt: string
  updatedAt: string
}

export interface WikiVerification {
  ownerUserId: string
  verifiedAt: string | null
  verifiedByUserId: string | null
  /** Days a verification lasts; null means it never expires. */
  intervalDays: number | null
  expiresAt: string | null
  state: "verified" | "expired"
}

export const WIKI_VERIFICATION_INTERVALS = [7, 30, 90, 180, 365] as const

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
  verification: WikiVerification | null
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

export type WikiShareRole = "viewer" | "editor"

export interface WikiSharedPageSummary extends WikiPageSummary {
  /** Top of a shared tree (its parent isn't shared with the user). */
  isRoot: boolean
  role: WikiShareRole
}

export interface WikiNavigation {
  spaces: WikiSpace[]
  /** Pages in the spaces above. */
  pages: WikiPageSummary[]
  /** Pages shared with the user outside those spaces ("Shared with Me"). */
  shared: { pages: WikiSharedPageSummary[] }
  favoritePageIds: string[]
  recentPageIds: string[]
}

/** Space pages and pages shared with the user, for lookups by id. */
export function allNavigationPages(navigation: WikiNavigation | undefined): WikiPageSummary[] {
  if (!navigation) return []
  return navigation.shared.pages.length > 0 ? [...navigation.pages, ...navigation.shared.pages] : navigation.pages
}

export interface WikiPageDetail {
  page: WikiPage
  space: WikiSpace
  /**
   * `role` is what the user can do on this page (space role or page share);
   * `spaceRole` alone decides space actions (move, trash, sharing).
   */
  access: { role: WikiRole; spaceRole: WikiRole | null; viaShare: boolean }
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

export interface WikiCommentAttachment {
  key: string
  name: string
  contentType: string
  size: number
}

export interface WikiComment {
  id: string
  authorUserId: string
  bodyHtml: string
  attachments: WikiCommentAttachment[]
  createdAt: string
  editedAt: string | null
}

export interface WikiCommentThread {
  id: string
  quote: string
  resolved: boolean
  resolvedAt: string | null
  resolvedByUserId: string | null
  createdByUserId: string
  createdAt: string
  lastActivityAt: string
  comments: WikiComment[]
}

export interface WikiCommentInput {
  bodyHtml: string
  attachments: WikiCommentAttachment[]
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
  comments: (pageId: string) => ["wiki", "comments", pageId] as const,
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
  allowPublicLinks?: boolean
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

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

type WikiThreadResponse = { thread: WikiCommentThread; users: WikiUserDirectory }

export const wikiCommentsQueryOptions = (pageId: string) =>
  queryOptions({
    queryKey: wikiKeys.comments(pageId),
    queryFn: () =>
      api<{ threads: WikiCommentThread[]; users: WikiUserDirectory }>(`/pages/${pageId}/comments`),
    staleTime: 30_000,
  })

/** A new 24-hex id, so the editor can anchor a thread before it's saved. */
export function newWikiCommentId() {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  // Leading timestamp, like a Mongo ObjectId, keeps ids roughly time-ordered.
  const seconds = Math.floor(Date.now() / 1000)
  bytes[0] = (seconds >>> 24) & 0xff
  bytes[1] = (seconds >>> 16) & 0xff
  bytes[2] = (seconds >>> 8) & 0xff
  bytes[3] = seconds & 0xff
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

export function createWikiCommentThread(
  pageId: string,
  payload: WikiCommentInput & { threadId: string; quote: string }
) {
  return api<WikiThreadResponse>(`/pages/${pageId}/comments`, { method: "POST", ...json(payload) })
}

export function replyToWikiComment(pageId: string, threadId: string, payload: WikiCommentInput) {
  return api<WikiThreadResponse>(`/pages/${pageId}/comments/${threadId}/replies`, {
    method: "POST",
    ...json(payload),
  })
}

export function updateWikiComment(pageId: string, threadId: string, commentId: string, payload: WikiCommentInput) {
  return api<WikiThreadResponse>(`/pages/${pageId}/comments/${threadId}/replies/${commentId}`, {
    method: "PUT",
    ...json(payload),
  })
}

export function deleteWikiComment(pageId: string, threadId: string, commentId: string) {
  return api<{ threadDeleted: boolean } & Partial<WikiThreadResponse>>(
    `/pages/${pageId}/comments/${threadId}/replies/${commentId}`,
    { method: "DELETE" }
  )
}

export function resolveWikiCommentThread(pageId: string, threadId: string, resolved: boolean) {
  return api<WikiThreadResponse>(`/pages/${pageId}/comments/${threadId}/resolve`, {
    method: "POST",
    ...json({ resolved }),
  })
}

export function deleteWikiCommentThread(pageId: string, threadId: string) {
  return api<{ deleted: boolean }>(`/pages/${pageId}/comments/${threadId}`, { method: "DELETE" })
}

// ---------------------------------------------------------------------------
// Sharing
// ---------------------------------------------------------------------------

export interface WikiPageSharing {
  canManage: boolean
  space: {
    name: string | null
    kind: WikiSpaceKind
    visibility: WikiSpaceVisibility
    orgRole: "viewer" | "editor"
    allowPublicLinks: boolean
  }
  shares: Array<{ userId: string; role: WikiShareRole; sharedByUserId: string; sharedAt: string }>
  inherited: Array<{ userId: string; role: WikiShareRole; pageId: string; pageTitle: string }>
  publicLink: { enabled: boolean; path: string | null }
  users: WikiUserDirectory
}

export const wikiSharingQueryOptions = (pageId: string) =>
  queryOptions({
    queryKey: [...wikiKeys.page(pageId), "sharing"] as const,
    queryFn: () => api<WikiPageSharing>(`/pages/${pageId}/sharing`),
  })

export function setWikiPageShare(pageId: string, userId: string, role: WikiShareRole | null) {
  return api<WikiPageSharing>(`/pages/${pageId}/sharing/people`, { method: "PUT", ...json({ userId, role }) })
}

export function setWikiPublicLink(pageId: string, payload: { enabled: boolean; reset?: boolean }) {
  return api<WikiPageSharing>(`/pages/${pageId}/sharing/public`, { method: "PUT", ...json(payload) })
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export interface WikiVerificationResult {
  verification: WikiVerification | null
  users: WikiUserDirectory
}

/** Verifies the page now; owner and interval are optional changes. */
export function verifyWikiPage(pageId: string, payload: { ownerUserId?: string; intervalDays?: number | null } = {}) {
  return api<WikiVerificationResult>(`/pages/${pageId}/verification`, { method: "PUT", ...json(payload) })
}

export function removeWikiPageVerification(pageId: string) {
  return api<WikiVerificationResult>(`/pages/${pageId}/verification`, { method: "DELETE" })
}

export interface WikiReviewPage extends WikiPageSummary {
  verification: WikiVerification | null
}

export const wikiReviewQueryOptions = queryOptions({
  queryKey: [...wikiKeys.all, "review"] as const,
  queryFn: () => api<{ pages: WikiReviewPage[]; users?: WikiUserDirectory }>("/verification/review"),
  staleTime: 60_000,
})

// ---------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------

export type WikiAiAction =
  | "summarize"
  | "improve"
  | "shorter"
  | "longer"
  | "fix"
  | "simplify"
  | "professional"
  | "casual"
  | "action-items"
  | "continue"
  | "draft"
  | "custom"
  | "ask"

/**
 * Runs an AI action on a page, calling `onText` with the full Markdown so far
 * as it streams. Resolves with the final text.
 */
export async function streamWikiAi(
  pageId: string,
  payload: { action: WikiAiAction; selection?: string; before?: string; prompt?: string },
  onText: (text: string) => void,
  signal?: AbortSignal
): Promise<string> {
  const response = await fetch(`${API_BASE}/pages/${pageId}/ai`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  })
  if (!response.ok || !response.body) {
    const data = await response.json().catch(() => ({}))
    throw new WikiApiError(data?.error || "AI is unavailable right now", response.status)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    text += decoder.decode(value, { stream: true })
    onText(text)
  }
  text += decoder.decode()
  onText(text)
  return text
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export function importWikiPages(payload: { key: string; fileName: string; spaceId: string; parentId: string | null }) {
  return api<{ imported: number; rootPageIds: string[]; skipped: string[] }>("/import", {
    method: "POST",
    ...json(payload),
  })
}
