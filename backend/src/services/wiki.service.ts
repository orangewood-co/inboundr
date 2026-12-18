import type { Types } from "mongoose";

import { OrganizationMember } from "../models/organization-member.model";
import { WikiLink, WIKI_LINK_TARGET_TYPES, type WikiLinkTargetType } from "../models/wiki-link.model";
import { WikiPage, type IWikiPage } from "../models/wiki-page.model";
import { WikiCommentThread } from "../models/wiki-comment.model";
import { WikiPageDoc } from "../models/wiki-page-doc.model";
import { WikiPageVersion, type WikiPageVersionReason } from "../models/wiki-page-version.model";
import {
  WikiSpace,
  WIKI_ORG_ROLES,
  WIKI_ROLES,
  type IWikiSpace,
  type IWikiSpaceMember,
  type WikiOrgRole,
  type WikiRole,
  type WikiSpaceVisibility,
} from "../models/wiki-space.model";
import { WikiTemplate } from "../models/wiki-template.model";
import { WikiFavorite, WikiPageVisit } from "../models/wiki-user-state.model";
import { createNotificationForRecipient } from "./notification.service";
import { resolveUsersByIds } from "./user-lookup.service";
import {
  canAdminister,
  canEdit,
  ensurePersonalSpace,
  getSpaceRole,
  isValidObjectId,
  listReadableSpaces,
  maxWikiRole,
  pageShareAccess,
  pageShareRecipients,
  readablePageClause,
  readableSpaceIds,
  readableWikiScope,
  scopeIsEmpty,
  canReadPageInScope,
  sharedPageScope,
  toObjectId,
  type WikiAccessContext,
} from "./wiki-access.service";
import {
  broadcastWikiPageSaved,
  closeWikiCollabConnections,
  flushLiveWikiDocuments,
  openWikiDocumentPageIds,
  pushHtmlToLiveWikiDocument,
} from "./wiki-collab-hub";
import { stripWikiCommentMarks, wikiHtmlToJson, wikiJsonToHtml } from "./wiki-doc.service";
import {
  extractWikiReferences,
  normalizeWikiIcon,
  normalizeWikiTitle,
  sanitizeWikiHtml,
  WIKI_CONTENT_MAX_CHARS,
  wikiHtmlToPlainText,
} from "./wiki-content.service";
import {
  computeWikiContentHash,
  removeWikiPagesFromIndex,
  scheduleWikiPageIndex,
  updateIndexedWikiPagesSpace,
} from "./wiki-index.service";
import { BUILT_IN_WIKI_TEMPLATES, findBuiltInTemplate } from "./wiki-templates";

export class WikiError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public details?: Record<string, unknown>
  ) {
    super(message);
  }
}

const ORDER_STEP = 1000;
const MAX_TREE_DEPTH = 64;
/** Deepest allowed nesting (top-level pages are depth 1). Kept well below
 * MAX_TREE_DEPTH so subtree walks always see every descendant. */
const MAX_PAGE_DEPTH = 24;
const MAX_NAVIGATION_PAGES = 5000;
const MAX_VERSIONS_PER_PAGE = 100;
/** Saves by the same author within this window extend the same version. */
const VERSION_COALESCE_MS = 15 * 60_000;
const MAX_SPACE_MEMBERS = 500;

type LeanPage = Pick<
  IWikiPage,
  | "organizationId"
  | "spaceId"
  | "parentId"
  | "title"
  | "icon"
  | "order"
  | "status"
  | "lastEditedAt"
  | "updatedByUserId"
  | "createdByUserId"
  | "createdAt"
  | "updatedAt"
> & { _id: Types.ObjectId };

export type LeanSpace = Pick<
  IWikiSpace,
  | "organizationId"
  | "kind"
  | "name"
  | "description"
  | "icon"
  | "ownerUserId"
  | "visibility"
  | "orgRole"
  | "members"
  | "status"
  | "createdByUserId"
  | "createdAt"
  | "updatedAt"
> & { _id: Types.ObjectId; allowPublicLinks?: boolean };

const PAGE_SUMMARY_FIELDS =
  "organizationId spaceId parentId title icon order status lastEditedAt updatedByUserId createdByUserId createdAt updatedAt";

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

export function serializeSpace(space: LeanSpace, role: WikiRole) {
  return {
    id: String(space._id),
    kind: space.kind,
    name: space.name,
    description: space.description ?? null,
    icon: space.icon ?? null,
    visibility: space.visibility,
    orgRole: space.orgRole,
    allowPublicLinks: space.allowPublicLinks !== false,
    members: space.kind === "personal" ? [] : space.members.map((m) => ({ userId: m.userId, role: m.role })),
    role,
    createdByUserId: space.createdByUserId,
    createdAt: space.createdAt,
    updatedAt: space.updatedAt,
  };
}

export function serializePageSummary(page: LeanPage) {
  return {
    id: String(page._id),
    spaceId: String(page.spaceId),
    parentId: page.parentId ? String(page.parentId) : null,
    title: page.title,
    icon: page.icon ?? null,
    order: page.order,
    lastEditedAt: page.lastEditedAt,
    updatedByUserId: page.updatedByUserId,
  };
}

export function serializeVerification(verification: IWikiPage["verification"] | undefined) {
  if (!verification?.verifiedAt) return null;
  const expired = Boolean(verification.expiresAt && verification.expiresAt.getTime() <= Date.now());
  return {
    ownerUserId: verification.ownerUserId ?? null,
    verifiedAt: verification.verifiedAt,
    verifiedByUserId: verification.verifiedByUserId ?? null,
    intervalDays: verification.intervalDays ?? null,
    expiresAt: verification.expiresAt ?? null,
    state: expired ? ("expired" as const) : ("verified" as const),
  };
}

function serializePage(page: LeanPage & Pick<IWikiPage, "contentHtml" | "revision">) {
  return {
    ...serializePageSummary(page),
    verification: serializeVerification((page as Partial<Pick<IWikiPage, "verification">>).verification),
    contentHtml: page.contentHtml,
    revision: page.revision,
    status: page.status,
    createdByUserId: page.createdByUserId,
    createdAt: page.createdAt,
    updatedAt: page.updatedAt,
  };
}

function snippetAround(text: string, query: string, radius = 80): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!query) return normalized.slice(0, radius * 2);
  const index = normalized.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0) return normalized.slice(0, radius * 2);
  const start = Math.max(0, index - radius);
  const end = Math.min(normalized.length, index + query.length + radius);
  return `${start > 0 ? "…" : ""}${normalized.slice(start, end)}${end < normalized.length ? "…" : ""}`;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function userDirectory(userIds: string[]) {
  const users = await resolveUsersByIds(userIds);
  const directory: Record<string, { name: string; email: string | null; image: string | null }> = {};
  for (const id of new Set(userIds.filter(Boolean))) {
    const user = users.get(id);
    directory[id] = {
      name: user?.name || user?.email || "Former member",
      email: user?.email ?? null,
      image: user?.image ?? null,
    };
  }
  return directory;
}

// ---------------------------------------------------------------------------
// Access helpers
// ---------------------------------------------------------------------------

async function loadSpace(ctx: WikiAccessContext, spaceId: unknown) {
  if (!isValidObjectId(spaceId)) throw new WikiError("Space not found", 404);
  const space = await WikiSpace.findOne({ _id: spaceId, organizationId: ctx.organizationId }).lean();
  const role = space ? getSpaceRole(space, ctx) : null;
  // Spaces the caller can't open are reported as missing, not forbidden, so
  // ids of private spaces can't be probed.
  if (!space || !role) throw new WikiError("Space not found", 404);
  return { space: space as LeanSpace, role };
}

/**
 * Loads a page the caller can open. `role` is their effective role (space
 * role or page share, whichever is stronger); `spaceRole` is the space part
 * alone, which space-level actions (move, trash, sharing) require.
 * `shareRootId` is set when only a share grants access: the topmost page
 * shared with them, above which they see nothing.
 */
export async function loadPage(
  ctx: WikiAccessContext,
  pageId: unknown,
  options: { allowTrashed?: boolean } = {}
) {
  if (!isValidObjectId(pageId)) throw new WikiError("Page not found", 404);
  const page = await WikiPage.findOne({ _id: pageId, organizationId: ctx.organizationId }).lean();
  if (!page) throw new WikiError("Page not found", 404);
  const space = await WikiSpace.findOne({ _id: page.spaceId, organizationId: ctx.organizationId }).lean();
  // Missing and inaccessible pages look the same, so ids can't be probed.
  if (!space || space.status !== "active") throw new WikiError("Page not found", 404);

  const spaceRole = getSpaceRole(space, ctx);
  let role: WikiRole | null = spaceRole;
  let shareRootId: string | null = null;
  if (!canEdit(spaceRole)) {
    const share = await pageShareAccess(ctx.organizationId, page, ctx.userId);
    if (share) {
      role = maxWikiRole(spaceRole, share.role);
      if (!spaceRole) shareRootId = share.rootId;
    }
  }
  if (!role) throw new WikiError("Page not found", 404);
  if (page.status !== "active" && !options.allowTrashed) throw new WikiError("Page not found", 404);
  return { page, space: space as LeanSpace, role, spaceRole, shareRootId };
}

/** Moving, trashing, duplicating and sharing stay with the page's space members. */
export function requireSpaceEditor(loaded: { spaceRole: WikiRole | null }) {
  if (!canEdit(loaded.spaceRole)) {
    throw new WikiError("Only editors of this page's space can do that", 403);
  }
}

/** After access to a space changes, open documents in it reconnect and re-check. */
async function reauthorizeLiveDocumentsInSpace(spaceId: Types.ObjectId) {
  const open = openWikiDocumentPageIds();
  if (open.length === 0) return;
  const inSpace = await WikiPage.find({ _id: { $in: open }, spaceId }).select("_id").lean();
  closeWikiCollabConnections(inSpace.map((page) => String(page._id)));
}

export function requireEditor(role: WikiRole) {
  if (!canEdit(role)) throw new WikiError("You have view-only access to this space", 403);
}

/** Every descendant of `rootId` (any status), breadth-first. */
async function collectDescendantIds(organizationId: Types.ObjectId, rootId: Types.ObjectId) {
  return (await collectDescendants(organizationId, rootId)).ids;
}

/** Descendants plus how many levels sit below `rootId` (0 for a leaf). */
async function collectDescendants(organizationId: Types.ObjectId, rootId: Types.ObjectId) {
  const ids: Types.ObjectId[] = [];
  let frontier = [rootId];
  let height = 0;
  while (frontier.length > 0 && height < MAX_TREE_DEPTH) {
    const children = await WikiPage.find({ organizationId, parentId: { $in: frontier } })
      .select("_id")
      .lean();
    frontier = children.map((child) => child._id as Types.ObjectId);
    if (frontier.length === 0) break;
    ids.push(...frontier);
    height++;
  }
  return { ids, height };
}

async function nextSiblingOrder(spaceId: Types.ObjectId, parentId: Types.ObjectId | null) {
  const last = await WikiPage.findOne({ spaceId, parentId, status: "active" })
    .sort({ order: -1 })
    .select("order")
    .lean();
  return (last?.order ?? 0) + ORDER_STEP;
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

export async function getNavigation(ctx: WikiAccessContext) {
  await ensurePersonalSpace(ctx);
  const [entries, shared] = await Promise.all([listReadableSpaces(ctx), sharedPageScope(ctx)]);
  const spaceIds = entries.map((entry) => entry.space._id);
  const readableSpaces = new Set(spaceIds.map(String));

  const [pages, sharedPages, favorites, visits] = await Promise.all([
    WikiPage.find({ organizationId: ctx.organizationId, spaceId: { $in: spaceIds }, status: "active" })
      .select(PAGE_SUMMARY_FIELDS)
      .sort({ order: 1, createdAt: 1 })
      .limit(MAX_NAVIGATION_PAGES)
      .lean(),
    // Pages people shared with the caller, outside spaces they can open.
    shared.objectIds.length > 0
      ? WikiPage.find({
          organizationId: ctx.organizationId,
          _id: { $in: shared.objectIds },
          spaceId: { $nin: spaceIds },
          status: "active",
        })
          .select(PAGE_SUMMARY_FIELDS)
          .sort({ order: 1, createdAt: 1 })
          .limit(MAX_NAVIGATION_PAGES)
          .lean()
      : Promise.resolve([]),
    WikiFavorite.find({ organizationId: ctx.organizationId, userId: ctx.userId })
      .sort({ createdAt: 1 })
      .lean(),
    WikiPageVisit.find({ organizationId: ctx.organizationId, userId: ctx.userId })
      .sort({ visitedAt: -1 })
      .limit(30)
      .lean(),
  ]);

  const sharedOnly = sharedPages.filter((page) => !readableSpaces.has(String(page.spaceId)));
  const sharedIds = new Set(sharedOnly.map((page) => String(page._id)));
  const visible = new Set([...pages, ...sharedOnly].map((page) => String(page._id)));
  const spaces = entries
    .map((entry) => serializeSpace(entry.space as LeanSpace, entry.role))
    // Personal space first, then team spaces alphabetically.
    .sort((a, b) =>
      a.kind !== b.kind ? (a.kind === "personal" ? -1 : 1) : a.name.localeCompare(b.name)
    );

  return {
    spaces,
    pages: pages.map((page) => serializePageSummary(page as LeanPage)),
    shared: {
      pages: sharedOnly.map((page) => ({
        ...serializePageSummary(page as LeanPage),
        // Shown at the top of "Shared with Me" (its parent isn't shared with them).
        isRoot: !page.parentId || !sharedIds.has(String(page.parentId)),
        role: shared.roles.get(String(page._id)) ?? "viewer",
      })),
    },
    favoritePageIds: favorites.map((f) => String(f.pageId)).filter((id) => visible.has(id)),
    recentPageIds: visits
      .map((v) => String(v.pageId))
      .filter((id) => visible.has(id))
      .slice(0, 12),
  };
}

// ---------------------------------------------------------------------------
// Spaces
// ---------------------------------------------------------------------------

export interface SpaceInput {
  name?: unknown;
  description?: unknown;
  icon?: unknown;
  visibility?: unknown;
  orgRole?: unknown;
  members?: unknown;
  allowPublicLinks?: unknown;
}

async function normalizeMembers(
  organizationId: Types.ObjectId,
  value: unknown
): Promise<IWikiSpaceMember[]> {
  if (!Array.isArray(value)) return [];
  const requested = new Map<string, WikiRole>();
  for (const item of value.slice(0, MAX_SPACE_MEMBERS)) {
    const userId = String((item as { userId?: unknown })?.userId ?? "").trim();
    const role = (item as { role?: unknown })?.role;
    if (!userId || !WIKI_ROLES.includes(role as WikiRole)) continue;
    requested.set(userId, role as WikiRole);
  }
  if (requested.size === 0) return [];

  // Only real members of this organization can be granted access.
  const members = await OrganizationMember.find({
    organizationId,
    userId: { $in: [...requested.keys()] },
  })
    .select("userId")
    .lean();
  const valid = new Set(members.map((member) => member.userId));
  return [...requested.entries()]
    .filter(([userId]) => valid.has(userId))
    .map(([userId, role]) => ({ userId, role }));
}

function normalizeVisibility(value: unknown, fallback: WikiSpaceVisibility): WikiSpaceVisibility {
  return value === "org" || value === "restricted" ? value : fallback;
}

function normalizeOrgRole(value: unknown, fallback: WikiOrgRole): WikiOrgRole {
  return WIKI_ORG_ROLES.includes(value as WikiOrgRole) ? (value as WikiOrgRole) : fallback;
}

export async function createSpace(ctx: WikiAccessContext, input: SpaceInput) {
  const name = normalizeWikiTitle(input.name).slice(0, 80);
  if (!name) throw new WikiError("Space name is required", 400);

  const members = await normalizeMembers(ctx.organizationId, input.members);
  // The creator always keeps admin rights on the space they made.
  const withCreator = [
    { userId: ctx.userId, role: "admin" as WikiRole },
    ...members.filter((member) => member.userId !== ctx.userId),
  ];

  const space = await WikiSpace.create({
    allowPublicLinks: input.allowPublicLinks !== false,
    organizationId: ctx.organizationId,
    kind: "team",
    name,
    description: String(input.description ?? "").trim().slice(0, 500) || null,
    icon: normalizeWikiIcon(input.icon),
    visibility: normalizeVisibility(input.visibility, "org"),
    orgRole: normalizeOrgRole(input.orgRole, "editor"),
    members: withCreator,
    status: "active",
    createdByUserId: ctx.userId,
  });

  const lean = space.toObject() as LeanSpace;
  return serializeSpace(lean, getSpaceRole(lean, ctx) ?? "admin");
}

export async function updateSpace(ctx: WikiAccessContext, spaceId: unknown, input: SpaceInput) {
  const { space, role } = await loadSpace(ctx, spaceId);
  if (!canAdminister(role)) throw new WikiError("Only space admins can change space settings", 403);

  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const name = normalizeWikiTitle(input.name).slice(0, 80);
    if (!name) throw new WikiError("Space name is required", 400);
    patch.name = name;
  }
  if (input.description !== undefined) {
    patch.description = String(input.description ?? "").trim().slice(0, 500) || null;
  }
  if (input.icon !== undefined) patch.icon = normalizeWikiIcon(input.icon);
  // Turning this off stops every existing public link in the space at once.
  if (input.allowPublicLinks !== undefined) patch.allowPublicLinks = input.allowPublicLinks === true;

  if (space.kind === "team") {
    if (input.visibility !== undefined) {
      patch.visibility = normalizeVisibility(input.visibility, space.visibility);
    }
    if (input.orgRole !== undefined) patch.orgRole = normalizeOrgRole(input.orgRole, space.orgRole);
    if (input.members !== undefined) {
      const members = await normalizeMembers(ctx.organizationId, input.members);
      // Never let an admin lock everyone out: keep at least one admin, and
      // keep the caller's own admin seat unless an org manager is editing.
      const hasAdmin = members.some((member) => member.role === "admin");
      if (!hasAdmin && !ctx.isOrgManager) {
        throw new WikiError("A space needs at least one admin", 400);
      }
      patch.members = members;
    }
  }

  const updated = await WikiSpace.findByIdAndUpdate(space._id, patch, { returnDocument: "after" }).lean();
  await reauthorizeLiveDocumentsInSpace(space._id as Types.ObjectId);
  if (!updated) throw new WikiError("Space not found", 404);
  const newRole = getSpaceRole(updated, ctx);
  return newRole ? serializeSpace(updated as LeanSpace, newRole) : null;
}

export async function archiveSpace(ctx: WikiAccessContext, spaceId: unknown) {
  const { space, role } = await loadSpace(ctx, spaceId);
  if (space.kind === "personal") throw new WikiError("Your private space can't be archived", 400);
  if (!canAdminister(role)) throw new WikiError("Only space admins can archive a space", 403);

  await WikiSpace.updateOne({ _id: space._id }, { status: "archived", archivedAt: new Date() });
  await reauthorizeLiveDocumentsInSpace(space._id as Types.ObjectId);
  const pages = await WikiPage.find({ spaceId: space._id }).select("_id").lean();
  await removeWikiPagesFromIndex(pages.map((page) => String(page._id)));
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

export interface CreatePageInput {
  spaceId?: unknown;
  parentId?: unknown;
  title?: unknown;
  icon?: unknown;
  templateId?: unknown;
}

async function resolveTemplate(ctx: WikiAccessContext, templateId: unknown) {
  const id = String(templateId ?? "").trim();
  if (!id) return null;
  const builtIn = findBuiltInTemplate(id);
  if (builtIn) return { contentHtml: builtIn.contentHtml, icon: builtIn.icon, name: builtIn.name };
  if (!isValidObjectId(id)) throw new WikiError("Template not found", 404);
  const template = await WikiTemplate.findOne({ _id: id, organizationId: ctx.organizationId }).lean();
  if (!template) throw new WikiError("Template not found", 404);
  return { contentHtml: template.contentHtml, icon: template.icon, name: template.name };
}

export async function createPage(ctx: WikiAccessContext, input: CreatePageInput) {
  let space: LeanSpace;
  if (input.parentId) {
    // Sub-pages need edit access to the parent, which a page share can give.
    const parent = await loadPage(ctx, input.parentId).catch(() => {
      throw new WikiError("Parent page not found", 404);
    });
    requireEditor(parent.role);
    if (input.spaceId !== undefined && String(input.spaceId) !== String(parent.space._id)) {
      throw new WikiError("Parent page not found", 404);
    }
    space = parent.space;
  } else {
    const loaded = await loadSpace(ctx, input.spaceId);
    requireEditor(loaded.role);
    space = loaded.space;
  }

  let parentId: Types.ObjectId | null = null;
  if (input.parentId) {
    if (!isValidObjectId(input.parentId)) throw new WikiError("Parent page not found", 404);
    const parent = await WikiPage.findOne({
      _id: input.parentId,
      organizationId: ctx.organizationId,
      spaceId: space._id,
      status: "active",
    })
      .select("_id")
      .lean();
    if (!parent) throw new WikiError("Parent page not found", 404);
    parentId = parent._id as Types.ObjectId;
    const parentDepth = (await ancestorsOf(ctx.organizationId, parentId)).length;
    if (parentDepth + 1 > MAX_PAGE_DEPTH) {
      throw new WikiError(`Pages can be nested at most ${MAX_PAGE_DEPTH} levels deep`, 400);
    }
  }

  const template = await resolveTemplate(ctx, input.templateId);
  const contentHtml = template ? sanitizeWikiHtml(template.contentHtml) : "";
  const contentText = wikiHtmlToPlainText(contentHtml);
  const title = normalizeWikiTitle(input.title);
  const references = extractWikiReferences(contentHtml);
  const now = new Date();

  const page = await WikiPage.create({
    organizationId: ctx.organizationId,
    spaceId: space._id,
    parentId,
    title,
    icon: input.icon !== undefined ? normalizeWikiIcon(input.icon) : (template?.icon ?? null),
    contentHtml,
    contentText,
    contentHash: computeWikiContentHash(title, contentText),
    order: await nextSiblingOrder(space._id, parentId),
    revision: 1,
    mentionedUserIds: [],
    status: "active",
    createdByUserId: ctx.userId,
    updatedByUserId: ctx.userId,
    lastEditedAt: now,
  });

  await rebuildLinks(page.toObject() as LeanPage, references);
  // Templates start with content: keep it restorable from Page History.
  if (contentHtml) await recordVersion(page.toObject() as IWikiPage & { _id: Types.ObjectId }, ctx.userId, "edit");
  if (contentText) scheduleWikiPageIndex(page._id as Types.ObjectId);

  return serializePage(page.toObject() as LeanPage & Pick<IWikiPage, "contentHtml" | "revision">);
}

async function ancestorsOf(organizationId: Types.ObjectId, parentId: Types.ObjectId | null) {
  const ancestors: Array<{ id: string; title: string; icon: string | null }> = [];
  let cursor = parentId;
  let guard = 0;
  while (cursor && guard < MAX_TREE_DEPTH) {
    const parent = await WikiPage.findOne({ _id: cursor, organizationId })
      .select("parentId title icon")
      .lean();
    if (!parent) break;
    ancestors.unshift({ id: String(parent._id), title: parent.title, icon: parent.icon ?? null });
    cursor = parent.parentId ?? null;
    guard++;
  }
  return ancestors;
}

/** Current titles of pages this page links to, so stale chip labels can be refreshed. */
async function resolveLinkedPages(ctx: WikiAccessContext, sourcePageId: Types.ObjectId) {
  const links = await WikiLink.find({ sourcePageId, targetType: "page" }).select("targetId").lean();
  const targetIds = links.map((link) => link.targetId).filter(isValidObjectId);
  if (targetIds.length === 0) return {};

  const [targets, scope] = await Promise.all([
    WikiPage.find({ _id: { $in: targetIds }, organizationId: ctx.organizationId })
      .select("spaceId title icon status")
      .lean(),
    readableWikiScope(ctx),
  ]);

  const result: Record<
    string,
    { title: string; icon: string | null; state: "active" | "trashed" | "restricted" | "missing" }
  > = {};
  // Deleted and inaccessible pages look the same, so links can't be used to
  // probe whether a private page exists.
  for (const id of targetIds) result[id] = { title: "", icon: null, state: "restricted" };
  for (const target of targets) {
    const id = String(target._id);
    // (Trashed pages drop out of shared scopes; they read as restricted.)
    if (!canReadPageInScope(scope, target)) {
      result[id] = { title: "", icon: null, state: "restricted" };
    } else {
      result[id] = {
        title: target.title,
        icon: target.icon ?? null,
        state: target.status === "active" ? "active" : "trashed",
      };
    }
  }
  return result;
}

export async function getPageDetail(ctx: WikiAccessContext, pageId: unknown) {
  const { page, space, role, spaceRole, shareRootId } = await loadPage(ctx, pageId, { allowTrashed: true });
  const pageObjectId = page._id as Types.ObjectId;

  const [allAncestors, children, linkedPages, favorite] = await Promise.all([
    ancestorsOf(ctx.organizationId, page.parentId ?? null),
    WikiPage.find({ organizationId: ctx.organizationId, parentId: pageObjectId, status: "active" })
      .select(PAGE_SUMMARY_FIELDS)
      .sort({ order: 1 })
      .lean(),
    resolveLinkedPages(ctx, pageObjectId),
    WikiFavorite.exists({ organizationId: ctx.organizationId, userId: ctx.userId, pageId: pageObjectId }),
  ]);

  if (page.status === "active") {
    await WikiPageVisit.updateOne(
      { organizationId: ctx.organizationId, userId: ctx.userId, pageId: pageObjectId },
      { $set: { visitedAt: new Date() } },
      { upsert: true }
    ).catch((err) => console.error("Failed to record wiki page visit:", err));
  }

  // People with only a share see the tree from the shared page down, and
  // nothing about the space it lives in.
  const viaShare = shareRootId !== null;
  const rootIndex = viaShare ? allAncestors.findIndex((ancestor) => ancestor.id === shareRootId) : -1;
  const ancestors = viaShare ? (rootIndex >= 0 ? allAncestors.slice(rootIndex) : []) : allAncestors;
  const serializedSpace = serializeSpace(space, role);

  return {
    page: serializePage(page as LeanPage & Pick<IWikiPage, "contentHtml" | "revision">),
    space: viaShare
      ? { ...serializedSpace, name: "Shared with Me", description: null, icon: null, members: [] }
      : serializedSpace,
    access: { role, spaceRole, viaShare },
    ancestors,
    children: children.map((child) => serializePageSummary(child as LeanPage)),
    linkedPages,
    isFavorite: Boolean(favorite),
    users: await userDirectory(
      [
        page.createdByUserId,
        page.updatedByUserId,
        page.verification?.ownerUserId ?? "",
        page.verification?.verifiedByUserId ?? "",
      ].filter(Boolean)
    ),
    trashed:
      page.status === "trashed"
        ? { trashedAt: page.trashedAt, trashedByUserId: page.trashedByUserId }
        : null,
  };
}

async function rebuildLinks(
  page: Pick<LeanPage, "_id" | "organizationId" | "spaceId">,
  references: ReturnType<typeof extractWikiReferences>
) {
  const pageId = page._id;
  await WikiLink.deleteMany({ sourcePageId: pageId });
  const rows = [
    ...references.pageIds
      .filter((id) => id !== String(pageId))
      .map((id) => ({ targetType: "page" as WikiLinkTargetType, targetId: id })),
    ...references.records.map((record) => ({ targetType: record.type, targetId: record.id })),
  ];
  if (rows.length === 0) return;
  await WikiLink.insertMany(
    rows.map((row) => ({
      organizationId: page.organizationId,
      sourcePageId: pageId,
      sourceSpaceId: page.spaceId,
      ...row,
    })),
    { ordered: false }
  );
}

async function recordVersion(
  page: Pick<IWikiPage, "organizationId" | "title" | "icon" | "contentHtml" | "revision"> & {
    _id: Types.ObjectId;
  },
  authorUserId: string,
  reason: WikiPageVersionReason
) {
  const latest = await WikiPageVersion.findOne({ pageId: page._id }).sort({ updatedAt: -1 });
  const snapshot = {
    title: page.title,
    icon: page.icon ?? null,
    contentHtml: page.contentHtml,
    revision: page.revision,
  };

  if (
    latest &&
    reason === "edit" &&
    latest.reason === "edit" &&
    latest.authorUserId === authorUserId &&
    // The starting content (template/duplicate) stays its own version.
    latest.revision > 1 &&
    Date.now() - latest.createdAt.getTime() < VERSION_COALESCE_MS
  ) {
    latest.set(snapshot);
    await latest.save();
    return;
  }

  await WikiPageVersion.create({
    organizationId: page.organizationId,
    pageId: page._id,
    authorUserId,
    reason,
    ...snapshot,
  });

  const excess = await WikiPageVersion.find({ pageId: page._id })
    .sort({ updatedAt: -1 })
    .skip(MAX_VERSIONS_PER_PAGE)
    .select("_id")
    .lean();
  if (excess.length > 0) {
    await WikiPageVersion.deleteMany({ _id: { $in: excess.map((version) => version._id) } });
  }
}

/**
 * Users who can open a space (or, given `page`, that page, which shares can
 * open to more people), among `candidateIds`.
 */
export async function filterUsersWithSpaceAccess(
  organizationId: Types.ObjectId,
  space: LeanSpace,
  candidateIds: string[],
  page?: { _id: unknown; parentId?: Types.ObjectId | null; shares?: IWikiPage["shares"] }
) {
  if (candidateIds.length === 0) return [];
  const [members, shared] = await Promise.all([
    OrganizationMember.find({ organizationId, userId: { $in: candidateIds } }).select("userId role").lean(),
    page ? pageShareRecipients(organizationId, page) : Promise.resolve(new Map<string, string>()),
  ]);
  return members
    .filter(
      (member) =>
        shared.has(member.userId) ||
        getSpaceRole(space, {
          organizationId,
          userId: member.userId,
          isOrgManager: member.role === "owner" || member.role === "admin",
        })
    )
    .map((member) => member.userId);
}

async function notifyNewMentions(input: {
  ctx: WikiAccessContext;
  space: LeanSpace;
  page: {
    _id: Types.ObjectId;
    parentId: Types.ObjectId | null;
    shares: IWikiPage["shares"];
    title: string;
    contentText: string;
    revision: number;
  };
  newlyMentioned: string[];
}) {
  try {
    const candidates = input.newlyMentioned.filter((id) => id !== input.ctx.userId);
    const recipients = await filterUsersWithSpaceAccess(
      input.ctx.organizationId,
      input.space,
      candidates,
      input.page
    );
    if (recipients.length === 0) return;

    const actor = (await resolveUsersByIds([input.ctx.userId])).get(input.ctx.userId);
    const actorName = actor?.name || actor?.email || "A teammate";
    const pageTitle = input.page.title || "Untitled";
    const pageId = String(input.page._id);

    await Promise.allSettled(
      recipients.map((recipientUserId) =>
        createNotificationForRecipient({
          organizationId: input.ctx.organizationId,
          recipientUserId,
          type: "wiki.page.mention",
          title: `${actorName} mentioned you in ${pageTitle}`,
          body: input.page.contentText.slice(0, 240) || null,
          actionUrl: `/wiki/${pageId}`,
          actorUserId: input.ctx.userId,
          entityType: "wiki_page",
          entityId: pageId,
          dedupeKey: `wiki-page-mention-${pageId}-${recipientUserId}-${input.page.revision}`,
        })
      )
    );
  } catch (err) {
    console.error("Failed to notify wiki mentions:", err);
  }
}

export interface UpdatePageInput {
  title?: unknown;
  icon?: unknown;
  contentHtml?: unknown;
  baseRevision?: unknown;
  force?: unknown;
}

async function applyPageUpdate(
  ctx: WikiAccessContext,
  loaded: Awaited<ReturnType<typeof loadPage>>,
  input: UpdatePageInput,
  reason: WikiPageVersionReason,
  /** "collab": the HTML came from the live document, so don't push it back. */
  source: "rest" | "collab" = "rest"
) {
  const { page, space } = loaded;
  const set: Record<string, unknown> = {};
  let contentChanged = false;
  let references: ReturnType<typeof extractWikiReferences> | null = null;

  if (input.title !== undefined) {
    const title = normalizeWikiTitle(input.title);
    if (title !== page.title) set.title = title;
  }
  if (input.icon !== undefined) {
    const icon = normalizeWikiIcon(input.icon);
    if (icon !== (page.icon ?? null)) set.icon = icon;
  }

  if (input.contentHtml !== undefined) {
    if (typeof input.contentHtml !== "string") throw new WikiError("Invalid page content", 400);
    // Content edits must be based on the latest revision, or they'd silently
    // overwrite someone else's save. Title/icon edits don't conflict.
    const baseRevision = Number(input.baseRevision);
    if (input.force !== true && (!Number.isFinite(baseRevision) || baseRevision !== page.revision)) {
      throw new WikiError("This page was changed by someone else", 409, {
        conflict: true,
        page: serializePage(page as LeanPage & Pick<IWikiPage, "contentHtml" | "revision">),
        users: await userDirectory([page.updatedByUserId]),
      });
    }

    if (input.contentHtml.length > WIKI_CONTENT_MAX_CHARS) {
      throw new WikiError("This page is too large to save. Split it into sub-pages.", 413);
    }
    // Through the editor schema, so stored HTML is exactly what the live
    // document will produce (no spurious changes on the next sync).
    const sanitized = sanitizeWikiHtml(input.contentHtml);
    const contentHtml = source === "rest" ? sanitizeWikiHtml(wikiJsonToHtml(wikiHtmlToJson(sanitized))) : sanitized;
    if (contentHtml !== page.contentHtml) {
      contentChanged = true;
      references = extractWikiReferences(contentHtml);
      set.contentHtml = contentHtml;
      set.contentText = wikiHtmlToPlainText(contentHtml);
      set.mentionedUserIds = references.mentionedUserIds;
    }
  }

  if (Object.keys(set).length === 0) {
    return serializePage(page as LeanPage & Pick<IWikiPage, "contentHtml" | "revision">);
  }

  const title = (set.title as string | undefined) ?? page.title;
  const contentText = (set.contentText as string | undefined) ?? page.contentText;
  set.contentHash = computeWikiContentHash(title, contentText);
  set.updatedByUserId = ctx.userId;
  set.lastEditedAt = new Date();

  // Content saves compare-and-set on the revision we validated against, so two
  // saves that raced past the check above can't both win. Title/icon-only
  // saves don't touch content and needn't conflict. Neither may write to a
  // page that was trashed in the meantime.
  const updated = await WikiPage.findOneAndUpdate(
    contentChanged
      ? { _id: page._id, status: "active", revision: page.revision }
      : { _id: page._id, status: "active" },
    { $set: set, $inc: { revision: contentChanged ? 1 : 0 } },
    { returnDocument: "after" }
  ).lean();
  if (!updated) {
    const latest = await WikiPage.findById(page._id).lean();
    if (!latest || latest.status !== "active") {
      throw new WikiError("This page was moved to the trash or deleted", 404);
    }
    throw new WikiError("This page was changed by someone else", 409, {
      conflict: true,
      page: latest ? serializePage(latest as LeanPage & Pick<IWikiPage, "contentHtml" | "revision">) : null,
      users: latest ? await userDirectory([latest.updatedByUserId]) : {},
    });
  }

  if (references) await rebuildLinks(updated as LeanPage, references);
  await recordVersion(updated as typeof updated & { _id: Types.ObjectId }, ctx.userId, reason);
  scheduleWikiPageIndex(updated._id as Types.ObjectId);

  if (references) {
    const previous = new Set(page.mentionedUserIds ?? []);
    const newlyMentioned = references.mentionedUserIds.filter((id) => !previous.has(id));
    if (newlyMentioned.length > 0) {
      void notifyNewMentions({
        ctx,
        space,
        page: {
          _id: updated._id as Types.ObjectId,
          parentId: updated.parentId ?? null,
          shares: updated.shares ?? [],
          title: updated.title,
          contentText: updated.contentText,
          revision: updated.revision,
        },
        newlyMentioned,
      });
    }
  }

  if (contentChanged && source === "rest") {
    await pushHtmlToLiveWikiDocument(String(updated._id), updated.contentHtml, ctx.userId).catch((err) =>
      console.error("Failed to update the live Wiki document:", err)
    );
  }
  broadcastWikiPageSaved(String(updated._id), {
    title: updated.title,
    icon: updated.icon ?? null,
    revision: updated.revision,
    lastEditedAt: (updated.lastEditedAt ?? new Date()).toISOString(),
    updatedByUserId: ctx.userId,
    contentChanged,
  });

  return serializePage(updated as LeanPage & Pick<IWikiPage, "contentHtml" | "revision">);
}

/** Access check used by the collaboration server (trashed pages open read-only). */
export async function getWikiPageAccess(ctx: WikiAccessContext, pageId: unknown) {
  return loadPage(ctx, pageId, { allowTrashed: true });
}

/**
 * Stores what the live document now says. `authorUserId` was authorized as an
 * editor when they connected; the save is attributed to them.
 */
export async function applyCollabContent(pageId: string, html: string, authorUserId: string) {
  const page = await WikiPage.findById(pageId).lean();
  if (!page || page.status !== "active") return null;
  const space = await WikiSpace.findById(page.spaceId).lean();
  if (!space) return null;
  const ctx: WikiAccessContext = {
    organizationId: page.organizationId as Types.ObjectId,
    userId: authorUserId,
    isOrgManager: false,
  };
  return applyPageUpdate(
    ctx,
    { page, space: space as LeanSpace, role: "editor", spaceRole: null, shareRootId: null },
    { contentHtml: html, force: true },
    "edit",
    "collab"
  );
}

export async function updatePage(ctx: WikiAccessContext, pageId: unknown, input: UpdatePageInput) {
  const loaded = await loadPage(ctx, pageId);
  requireEditor(loaded.role);
  return applyPageUpdate(ctx, loaded, input, "edit");
}

export interface MovePageInput {
  spaceId?: unknown;
  parentId?: unknown;
  /** Position among the new siblings (0 = first). Omitted = last. */
  index?: unknown;
}

export async function movePage(ctx: WikiAccessContext, pageId: unknown, input: MovePageInput) {
  const loaded = await loadPage(ctx, pageId);
  requireSpaceEditor(loaded);
  const { page, space } = loaded;

  let targetSpace = space;
  if (input.spaceId !== undefined && String(input.spaceId) !== String(space._id)) {
    const target = await loadSpace(ctx, input.spaceId);
    requireEditor(target.role);
    targetSpace = target.space;
  }

  const subtree = await collectDescendants(ctx.organizationId, page._id as Types.ObjectId);
  const descendants = subtree.ids;
  const descendantSet = new Set(descendants.map(String));

  let parentId: Types.ObjectId | null = null;
  let parentDepth = 0;
  if (input.parentId) {
    if (!isValidObjectId(input.parentId)) throw new WikiError("Parent page not found", 404);
    if (String(input.parentId) === String(page._id) || descendantSet.has(String(input.parentId))) {
      throw new WikiError("A page can't be moved inside itself", 400);
    }
    const parent = await WikiPage.findOne({
      _id: input.parentId,
      organizationId: ctx.organizationId,
      spaceId: targetSpace._id,
      status: "active",
    })
      .select("_id")
      .lean();
    if (!parent) throw new WikiError("Parent page not found", 404);
    parentId = parent._id as Types.ObjectId;
    // Walking up from the new parent also catches cycles the descendant scan
    // could miss (e.g. a concurrent move).
    const chain = await ancestorsOf(ctx.organizationId, parentId);
    if (chain.some((ancestor) => ancestor.id === String(page._id))) {
      throw new WikiError("A page can't be moved inside itself", 400);
    }
    parentDepth = chain.length;
  }
  if (parentDepth + 1 + subtree.height > MAX_PAGE_DEPTH) {
    throw new WikiError(`Pages can be nested at most ${MAX_PAGE_DEPTH} levels deep`, 400);
  }

  const siblings = await WikiPage.find({
    organizationId: ctx.organizationId,
    spaceId: targetSpace._id,
    parentId,
    status: "active",
    _id: { $ne: page._id },
  })
    .select("_id")
    .sort({ order: 1, createdAt: 1 })
    .lean();

  const requestedIndex = Number(input.index);
  const index = Number.isInteger(requestedIndex)
    ? Math.min(Math.max(requestedIndex, 0), siblings.length)
    : siblings.length;
  const orderedIds = siblings.map((sibling) => sibling._id as Types.ObjectId);
  orderedIds.splice(index, 0, page._id as Types.ObjectId);

  await WikiPage.bulkWrite(
    orderedIds.map((id, position) => ({
      updateOne: {
        filter: { _id: id },
        update: {
          $set: {
            order: (position + 1) * ORDER_STEP,
            ...(String(id) === String(page._id) ? { parentId, spaceId: targetSpace._id } : {}),
          },
        },
      },
    }))
  );

  if (String(targetSpace._id) !== String(space._id)) {
    // The whole subtree changes space (access follows the space).
    if (descendants.length > 0) {
      await WikiPage.updateMany({ _id: { $in: descendants } }, { $set: { spaceId: targetSpace._id } });
    }
    const movedIds = [page._id as Types.ObjectId, ...descendants];
    await WikiLink.updateMany(
      { sourcePageId: { $in: movedIds } },
      { $set: { sourceSpaceId: targetSpace._id } }
    );
    await updateIndexedWikiPagesSpace(movedIds.map(String), String(targetSpace._id));
    // Access follows the space: make live editors re-authorize.
    closeWikiCollabConnections(movedIds.map(String));
  }

  return { moved: true };
}

export async function duplicatePage(ctx: WikiAccessContext, pageId: unknown) {
  const loaded = await loadPage(ctx, pageId);
  requireSpaceEditor(loaded);
  const { page } = loaded;

  // Insert right below the original.
  const siblings = await WikiPage.find({
    spaceId: page.spaceId,
    parentId: page.parentId ?? null,
    status: "active",
  })
    .select("_id")
    .sort({ order: 1, createdAt: 1 })
    .lean();

  const now = new Date();
  const title = normalizeWikiTitle(`${page.title || "Untitled"} (Copy)`);
  const copy = await WikiPage.create({
    organizationId: page.organizationId,
    spaceId: page.spaceId,
    parentId: page.parentId ?? null,
    title,
    icon: page.icon ?? null,
    contentHtml: stripWikiCommentMarks(page.contentHtml),
    contentText: page.contentText,
    contentHash: computeWikiContentHash(title, page.contentText),
    order: 0,
    revision: 1,
    // Mentions in a copy shouldn't re-notify anyone, so they count as seen.
    mentionedUserIds: page.mentionedUserIds ?? [],
    status: "active",
    createdByUserId: ctx.userId,
    updatedByUserId: ctx.userId,
    lastEditedAt: now,
  });

  const orderedIds = siblings.map((sibling) => String(sibling._id));
  orderedIds.splice(orderedIds.indexOf(String(page._id)) + 1, 0, String(copy._id));
  await WikiPage.bulkWrite(
    orderedIds.map((id, position) => ({
      updateOne: { filter: { _id: id }, update: { $set: { order: (position + 1) * ORDER_STEP } } },
    }))
  );

  await rebuildLinks(copy.toObject() as LeanPage, extractWikiReferences(copy.contentHtml));
  if (copy.contentHtml) await recordVersion(copy.toObject() as IWikiPage & { _id: Types.ObjectId }, ctx.userId, "edit");
  scheduleWikiPageIndex(copy._id as Types.ObjectId);
  return serializePageSummary(copy.toObject() as LeanPage);
}

export async function trashPage(ctx: WikiAccessContext, pageId: unknown) {
  const loaded = await loadPage(ctx, pageId);
  requireSpaceEditor(loaded);
  const { page } = loaded;

  const now = new Date();
  const descendants = await collectDescendantIds(ctx.organizationId, page._id as Types.ObjectId);
  // Trashed pages reject saves, so store what open editors have typed first.
  await flushLiveWikiDocuments([String(page._id), ...descendants.map(String)]);
  await WikiPage.updateOne(
    { _id: page._id },
    {
      $set: {
        status: "trashed",
        trashedAt: now,
        trashedByUserId: ctx.userId,
        trashedWithPageId: null,
        // Chunks are dropped below; a restore must index the page again.
        indexedHash: null,
      },
    }
  );
  if (descendants.length > 0) {
    // Only descendants that were still live go down with this page; ones
    // trashed earlier keep their own trash entry.
    await WikiPage.updateMany(
      { _id: { $in: descendants }, status: "active" },
      {
        $set: {
          status: "trashed",
          trashedAt: now,
          trashedByUserId: ctx.userId,
          trashedWithPageId: page._id,
          indexedHash: null,
        },
      }
    );
  }
  await removeWikiPagesFromIndex([String(page._id), ...descendants.map(String)]);
  closeWikiCollabConnections([String(page._id), ...descendants.map(String)]);
  return { trashed: true };
}

export async function restorePage(ctx: WikiAccessContext, pageId: unknown) {
  const loaded = await loadPage(ctx, pageId, { allowTrashed: true });
  requireSpaceEditor(loaded);
  const { page } = loaded;
  if (page.status !== "trashed") return { restored: true };
  if (page.trashedWithPageId) {
    throw new WikiError("Restore the parent page this page was deleted with", 400);
  }

  // Back under its old parent if that still exists; otherwise top level.
  let parentId = page.parentId ?? null;
  if (parentId) {
    const parentActive = await WikiPage.exists({ _id: parentId, spaceId: page.spaceId, status: "active" });
    if (!parentActive) parentId = null;
  }

  const restoreFields = { status: "active", trashedAt: null, trashedByUserId: null, trashedWithPageId: null };
  await WikiPage.updateOne(
    { _id: page._id },
    { $set: { ...restoreFields, parentId, order: await nextSiblingOrder(page.spaceId, parentId) } }
  );
  const companions = await WikiPage.find({ trashedWithPageId: page._id }).select("_id").lean();
  await WikiPage.updateMany({ trashedWithPageId: page._id }, { $set: restoreFields });

  for (const id of [page._id, ...companions.map((c) => c._id)]) {
    scheduleWikiPageIndex(id as Types.ObjectId);
  }
  closeWikiCollabConnections([String(page._id), ...companions.map((c) => String(c._id))]);
  return { restored: true };
}

export async function deletePagePermanently(ctx: WikiAccessContext, pageId: unknown) {
  const { page, role } = await loadPage(ctx, pageId, { allowTrashed: true });
  if (!canAdminister(role)) throw new WikiError("Only space admins can delete pages permanently", 403);
  if (page.status !== "trashed") throw new WikiError("Move the page to the trash first", 400);
  if (page.trashedWithPageId) {
    throw new WikiError("Delete the parent page this page was deleted with", 400);
  }

  const companions = await WikiPage.find({ trashedWithPageId: page._id }).select("_id").lean();
  const ids = [page._id as Types.ObjectId, ...companions.map((c) => c._id as Types.ObjectId)];

  await Promise.all([
    WikiPage.deleteMany({ _id: { $in: ids } }),
    WikiPageVersion.deleteMany({ pageId: { $in: ids } }),
    WikiLink.deleteMany({ sourcePageId: { $in: ids } }),
    WikiFavorite.deleteMany({ pageId: { $in: ids } }),
    WikiPageVisit.deleteMany({ pageId: { $in: ids } }),
    WikiPageDoc.deleteMany({ pageId: { $in: ids } }),
    WikiCommentThread.deleteMany({ pageId: { $in: ids } }),
  ]);
  closeWikiCollabConnections(ids.map(String));
  // Children of deleted pages (normally ones trashed separately) become
  // top-level, so nothing is left pointing at a page that no longer exists.
  await WikiPage.updateMany({ parentId: { $in: ids } }, { $set: { parentId: null } });
  await removeWikiPagesFromIndex(ids.map(String));
  return { deleted: true };
}

export async function listTrash(ctx: WikiAccessContext) {
  const entries = await listReadableSpaces(ctx);
  const editable = entries.filter((entry) => canEdit(entry.role));
  const spaceById = new Map(editable.map((entry) => [String(entry.space._id), entry.space]));

  const pages = await WikiPage.find({
    organizationId: ctx.organizationId,
    spaceId: { $in: editable.map((entry) => entry.space._id) },
    status: "trashed",
    trashedWithPageId: null,
  })
    .select(`${PAGE_SUMMARY_FIELDS} trashedAt trashedByUserId`)
    .sort({ trashedAt: -1 })
    .limit(200)
    .lean();

  const users = await userDirectory(pages.map((page) => page.trashedByUserId ?? ""));
  return {
    pages: pages.map((page) => {
      const space = spaceById.get(String(page.spaceId));
      return {
        ...serializePageSummary(page as LeanPage),
        spaceName: space?.name ?? "",
        spaceIcon: space?.icon ?? null,
        trashedAt: page.trashedAt,
        trashedByUserId: page.trashedByUserId,
      };
    }),
    users,
  };
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

export async function listVersions(ctx: WikiAccessContext, pageId: unknown) {
  const { page } = await loadPage(ctx, pageId, { allowTrashed: true });
  const versions = await WikiPageVersion.find({ pageId: page._id })
    .select("-contentHtml")
    .sort({ updatedAt: -1 })
    .lean();
  return {
    versions: versions.map((version) => ({
      id: String(version._id),
      title: version.title,
      icon: version.icon ?? null,
      revision: version.revision,
      reason: version.reason,
      authorUserId: version.authorUserId,
      createdAt: version.createdAt,
      updatedAt: version.updatedAt,
    })),
    users: await userDirectory(versions.map((version) => version.authorUserId)),
  };
}

export async function getVersion(ctx: WikiAccessContext, pageId: unknown, versionId: unknown) {
  const { page } = await loadPage(ctx, pageId, { allowTrashed: true });
  if (!isValidObjectId(versionId)) throw new WikiError("Version not found", 404);
  const version = await WikiPageVersion.findOne({ _id: versionId, pageId: page._id }).lean();
  if (!version) throw new WikiError("Version not found", 404);
  return {
    id: String(version._id),
    title: version.title,
    icon: version.icon ?? null,
    contentHtml: version.contentHtml,
    revision: version.revision,
    authorUserId: version.authorUserId,
    updatedAt: version.updatedAt,
  };
}

export async function restoreVersion(ctx: WikiAccessContext, pageId: unknown, versionId: unknown) {
  const loaded = await loadPage(ctx, pageId);
  requireEditor(loaded.role);
  if (!isValidObjectId(versionId)) throw new WikiError("Version not found", 404);
  const version = await WikiPageVersion.findOne({ _id: versionId, pageId: loaded.page._id }).lean();
  if (!version) throw new WikiError("Version not found", 404);

  return applyPageUpdate(
    ctx,
    loaded,
    { title: version.title, icon: version.icon, contentHtml: version.contentHtml, force: true },
    "restore"
  );
}

// ---------------------------------------------------------------------------
// Backlinks, record references, search
// ---------------------------------------------------------------------------

async function pagesLinkingTo(ctx: WikiAccessContext, targetType: WikiLinkTargetType, targetId: string) {
  const scope = await readableWikiScope(ctx);
  const readable = scope.spaces;
  const links = await WikiLink.find({
    organizationId: ctx.organizationId,
    targetType,
    targetId,
    ...(scope.shared.objectIds.length > 0
      ? { $or: [{ sourceSpaceId: { $in: readable.objectIds } }, { sourcePageId: { $in: scope.shared.objectIds } }] }
      : { sourceSpaceId: { $in: readable.objectIds } }),
  })
    .select("sourcePageId")
    .limit(500)
    .lean();
  const sourceIds = [...new Set(links.map((link) => String(link.sourcePageId)))];
  if (sourceIds.length === 0) return [];

  const [pages, spaces] = await Promise.all([
    WikiPage.find({ _id: { $in: sourceIds }, status: "active", ...readablePageClause(scope) })
      .select(`${PAGE_SUMMARY_FIELDS} contentText`)
      .sort({ lastEditedAt: -1 })
      .limit(100)
      .lean(),
    WikiSpace.find({ _id: { $in: readable.objectIds } }).select("name icon").lean(),
  ]);
  const spaceById = new Map(spaces.map((space) => [String(space._id), space]));

  return pages.map((page) => {
    const space = spaceById.get(String(page.spaceId));
    return {
      ...serializePageSummary(page as LeanPage),
      spaceName: space?.name ?? "Shared with Me",
      spaceIcon: space?.icon ?? null,
      excerpt: page.contentText.replace(/\s+/g, " ").trim().slice(0, 160),
    };
  });
}

export async function getBacklinks(ctx: WikiAccessContext, pageId: unknown) {
  const { page } = await loadPage(ctx, pageId, { allowTrashed: true });
  return { pages: await pagesLinkingTo(ctx, "page", String(page._id)) };
}

export async function getRecordReferences(ctx: WikiAccessContext, type: unknown, id: unknown) {
  const targetType = String(type ?? "") as WikiLinkTargetType;
  const targetId = String(id ?? "").trim();
  if (targetType === "page" || !WIKI_LINK_TARGET_TYPES.includes(targetType) || !targetId) {
    throw new WikiError("Unknown record", 400);
  }
  return { pages: await pagesLinkingTo(ctx, targetType, targetId) };
}

export async function searchPages(ctx: WikiAccessContext, rawQuery: unknown, rawLimit?: unknown) {
  const query = String(rawQuery ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const limit = Math.min(Math.max(Number(rawLimit) || 10, 1), 30);
  const scope = await readableWikiScope(ctx);
  const readable = scope.spaces;
  if (scopeIsEmpty(scope)) return { pages: [] };

  const base = {
    organizationId: ctx.organizationId,
    status: "active" as const,
    ...readablePageClause(scope),
  };

  const spaces = await WikiSpace.find({ _id: { $in: readable.objectIds } }).select("name icon").lean();
  const spaceById = new Map(spaces.map((space) => [String(space._id), space]));
  const decorate = (page: LeanPage & { contentText?: string }, matchedIn: "title" | "content") => {
    const space = spaceById.get(String(page.spaceId));
    return {
      ...serializePageSummary(page),
      spaceName: space?.name ?? "Shared with Me",
      spaceIcon: space?.icon ?? null,
      matchedIn,
      snippet: snippetAround(page.contentText ?? "", matchedIn === "content" ? query : ""),
    };
  };

  if (!query) {
    const recent = await WikiPage.find(base)
      .select(`${PAGE_SUMMARY_FIELDS} contentText`)
      .sort({ lastEditedAt: -1 })
      .limit(limit)
      .lean();
    return { pages: recent.map((page) => decorate(page as LeanPage, "title")) };
  }

  const regex = new RegExp(escapeRegex(query), "i");
  const titleMatches = await WikiPage.find({ ...base, title: regex })
    .select(`${PAGE_SUMMARY_FIELDS} contentText`)
    .sort({ lastEditedAt: -1 })
    .limit(limit)
    .lean();
  const seen = new Set(titleMatches.map((page) => String(page._id)));

  const remaining = limit - titleMatches.length;
  const contentMatches =
    remaining > 0
      ? await WikiPage.find({
          ...base,
          _id: { $nin: [...seen].map(toObjectId) },
          contentText: regex,
        })
          .select(`${PAGE_SUMMARY_FIELDS} contentText`)
          .sort({ lastEditedAt: -1 })
          .limit(remaining)
          .lean()
      : [];

  // Exact/prefix title matches first.
  const lowered = query.toLowerCase();
  titleMatches.sort((a, b) => {
    const score = (title: string) =>
      title.toLowerCase() === lowered ? 0 : title.toLowerCase().startsWith(lowered) ? 1 : 2;
    return score(a.title) - score(b.title);
  });

  return {
    pages: [
      ...titleMatches.map((page) => decorate(page as LeanPage, "title")),
      ...contentMatches.map((page) => decorate(page as LeanPage, "content")),
    ],
  };
}

// ---------------------------------------------------------------------------
// Favorites
// ---------------------------------------------------------------------------

export async function setFavorite(ctx: WikiAccessContext, pageId: unknown, favorite: boolean) {
  const { page } = await loadPage(ctx, pageId);
  const filter = { organizationId: ctx.organizationId, userId: ctx.userId, pageId: page._id };
  if (favorite) {
    await WikiFavorite.updateOne(filter, { $setOnInsert: filter }, { upsert: true });
  } else {
    await WikiFavorite.deleteOne(filter);
  }
  return { isFavorite: favorite };
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export async function listTemplates(ctx: WikiAccessContext) {
  const custom = await WikiTemplate.find({ organizationId: ctx.organizationId })
    .sort({ name: 1 })
    .lean();
  return {
    templates: [
      ...BUILT_IN_WIKI_TEMPLATES.map((template) => ({
        ...template,
        builtIn: true,
        canDelete: false,
      })),
      ...custom.map((template) => ({
        id: String(template._id),
        name: template.name,
        description: template.description ?? "",
        icon: template.icon ?? null,
        contentHtml: template.contentHtml,
        builtIn: false,
        canDelete: ctx.isOrgManager || template.createdByUserId === ctx.userId,
      })),
    ],
  };
}

export async function createTemplateFromPage(
  ctx: WikiAccessContext,
  input: { pageId?: unknown; name?: unknown; description?: unknown }
) {
  const { page, role } = await loadPage(ctx, input.pageId);
  requireEditor(role);
  const name = normalizeWikiTitle(input.name ?? page.title).slice(0, 80);
  if (!name) throw new WikiError("Template name is required", 400);

  const template = await WikiTemplate.create({
    organizationId: ctx.organizationId,
    name,
    description: String(input.description ?? "").trim().slice(0, 240) || null,
    icon: page.icon ?? null,
    contentHtml: stripWikiCommentMarks(page.contentHtml),
    createdByUserId: ctx.userId,
  });
  return { id: String(template._id), name: template.name };
}

export async function deleteTemplate(ctx: WikiAccessContext, templateId: unknown) {
  if (!isValidObjectId(templateId)) throw new WikiError("Template not found", 404);
  const template = await WikiTemplate.findOne({ _id: templateId, organizationId: ctx.organizationId });
  if (!template) throw new WikiError("Template not found", 404);
  if (!ctx.isOrgManager && template.createdByUserId !== ctx.userId) {
    throw new WikiError("Only the template's creator or an admin can delete it", 403);
  }
  await template.deleteOne();
  return { deleted: true };
}
