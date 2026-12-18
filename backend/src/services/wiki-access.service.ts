import mongoose, { type Types } from "mongoose";
import type { OrganizationRequest } from "../middleware/auth.middleware";
import { WikiPage, type IWikiPageShare, type WikiShareRole } from "../models/wiki-page.model";
import {
  WikiSpace,
  WIKI_ROLES,
  type IWikiSpace,
  type WikiRole,
} from "../models/wiki-space.model";

/**
 * Wiki access is decided per space; pages inherit their space's access.
 *
 * - Personal spaces belong to exactly one user. Not even organization admins
 *   can open them: they are private notes.
 * - Team spaces with visibility "org" give every member `orgRole`; explicit
 *   members can be granted more (never less).
 * - Restricted team spaces are visible to listed members only.
 * - Organization owners/admins administer every team space.
 * - Pages can also be shared with people directly. A share covers the page
 *   and everything nested under it, and only ever adds access.
 */

export interface WikiAccessContext {
  organizationId: Types.ObjectId;
  userId: string;
  isOrgManager: boolean;
}

type SpaceAccessShape = Pick<
  IWikiSpace,
  "kind" | "ownerUserId" | "visibility" | "orgRole" | "members" | "status"
>;

export function wikiAccessContext(req: OrganizationRequest): WikiAccessContext {
  const role = req.organizationMembership.role;
  return {
    organizationId: req.organization._id as Types.ObjectId,
    userId: req.user.id,
    isOrgManager: role === "owner" || role === "admin",
  };
}

export function maxWikiRole(...roles: Array<WikiRole | null | undefined>): WikiRole | null {
  let best = -1;
  for (const role of roles) {
    if (!role) continue;
    best = Math.max(best, WIKI_ROLES.indexOf(role));
  }
  return best >= 0 ? WIKI_ROLES[best]! : null;
}

export function getSpaceRole(space: SpaceAccessShape, ctx: WikiAccessContext): WikiRole | null {
  if (space.status !== "active") return null;

  if (space.kind === "personal") {
    return space.ownerUserId === ctx.userId ? "admin" : null;
  }

  const memberRole = space.members.find((member) => member.userId === ctx.userId)?.role ?? null;
  return maxWikiRole(
    memberRole,
    space.visibility === "org" ? space.orgRole : null,
    ctx.isOrgManager ? "admin" : null
  );
}

export function canEdit(role: WikiRole | null): boolean {
  return role === "editor" || role === "admin";
}

export function canAdminister(role: WikiRole | null): boolean {
  return role === "admin";
}

/** Mongo filter matching every active space the user can at least view. */
export function readableSpaceFilter(ctx: WikiAccessContext): Record<string, unknown> {
  const clauses: Record<string, unknown>[] = [
    { kind: "personal", ownerUserId: ctx.userId },
    { kind: "team", visibility: "org" },
    { kind: "team", "members.userId": ctx.userId },
  ];
  if (ctx.isOrgManager) clauses.push({ kind: "team" });

  return {
    organizationId: ctx.organizationId,
    status: "active",
    $or: clauses,
  };
}

export async function listReadableSpaces(ctx: WikiAccessContext) {
  const spaces = await WikiSpace.find(readableSpaceFilter(ctx)).lean();
  return spaces
    .map((space) => ({ space, role: getSpaceRole(space, ctx) }))
    .filter((entry): entry is { space: typeof entry.space; role: WikiRole } => entry.role !== null);
}

/** Ids of every space the user can read, as ObjectIds (Mongo) and strings (Postgres). */
export async function readableSpaceIds(ctx: WikiAccessContext) {
  const entries = await listReadableSpaces(ctx);
  return {
    objectIds: entries.map((entry) => entry.space._id as Types.ObjectId),
    strings: entries.map((entry) => String(entry.space._id)),
    roles: new Map(entries.map((entry) => [String(entry.space._id), entry.role])),
  };
}

/**
 * Lazily provisions the caller's personal space. Upsert + unique index keeps
 * concurrent first visits from creating two; the loser of that race reads the
 * winner's space instead of failing.
 */
export async function ensurePersonalSpace(ctx: WikiAccessContext) {
  try {
    return await upsertPersonalSpace(ctx);
  } catch (err) {
    if ((err as { code?: number })?.code !== 11000) throw err;
    return WikiSpace.findOne({
      organizationId: ctx.organizationId,
      kind: "personal",
      ownerUserId: ctx.userId,
    }).lean();
  }
}

function upsertPersonalSpace(ctx: WikiAccessContext) {
  return WikiSpace.findOneAndUpdate(
    { organizationId: ctx.organizationId, kind: "personal", ownerUserId: ctx.userId },
    {
      $setOnInsert: {
        organizationId: ctx.organizationId,
        kind: "personal",
        ownerUserId: ctx.userId,
        name: "Private",
        description: "Only you can see pages in this space.",
        icon: "🔒",
        visibility: "restricted",
        orgRole: "viewer",
        members: [],
        status: "active",
        createdByUserId: ctx.userId,
      },
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
  ).lean();
}

export function isValidObjectId(value: unknown): value is string {
  return typeof value === "string" && mongoose.Types.ObjectId.isValid(value);
}

export function toObjectId(value: string): Types.ObjectId {
  return new mongoose.Types.ObjectId(value);
}

// ---------------------------------------------------------------------------
// Page shares
// ---------------------------------------------------------------------------

/** Walking up a tree never goes further than this (pages nest far less deep). */
const MAX_ANCESTOR_WALK = 64;

const shareRank = (role: WikiShareRole) => (role === "editor" ? 1 : 0);

type ShareWalkNode = { _id: unknown; parentId?: Types.ObjectId | null; shares?: IWikiPageShare[] };

/** The page and its ancestors, nearest first (only the fields shares need). */
async function shareChain(organizationId: Types.ObjectId, page: ShareWalkNode) {
  const chain: ShareWalkNode[] = [page];
  let parentId = page.parentId ?? null;
  while (parentId && chain.length < MAX_ANCESTOR_WALK) {
    const parent = await WikiPage.findOne({ _id: parentId, organizationId }).select("parentId shares").lean();
    if (!parent) break;
    chain.push(parent as ShareWalkNode);
    parentId = parent.parentId ?? null;
  }
  return chain;
}

/**
 * What shares on `page` or its ancestors give `userId`: the strongest role,
 * and the topmost shared page (people see the tree from there down).
 */
export async function pageShareAccess(
  organizationId: Types.ObjectId,
  page: ShareWalkNode,
  userId: string
): Promise<{ role: WikiShareRole; rootId: string } | null> {
  const chain = await shareChain(organizationId, page);
  let role: WikiShareRole | null = null;
  let rootId: string | null = null;
  for (const node of chain) {
    const share = node.shares?.find((entry) => entry.userId === userId);
    if (!share) continue;
    if (!role || shareRank(share.role) > shareRank(role)) role = share.role;
    rootId = String(node._id);
  }
  return role && rootId ? { role, rootId } : null;
}

/** Everyone `page` is shared with (directly or through an ancestor), with their strongest role. */
export async function pageShareRecipients(organizationId: Types.ObjectId, page: ShareWalkNode) {
  const chain = await shareChain(organizationId, page);
  const roles = new Map<string, WikiShareRole>();
  for (const node of chain) {
    for (const share of node.shares ?? []) {
      const current = roles.get(share.userId);
      if (!current || shareRank(share.role) > shareRank(current)) roles.set(share.userId, share.role);
    }
  }
  return roles;
}

/**
 * Active pages shared with the user (and everything under them), in active
 * spaces. Used next to `readableSpaceIds` by lists, search and Chat.
 */
export async function sharedPageScope(ctx: WikiAccessContext) {
  const roots = await WikiPage.find({
    organizationId: ctx.organizationId,
    "shares.userId": ctx.userId,
    status: "active",
  })
    .select("_id spaceId shares")
    .lean();

  const roles = new Map<string, WikiShareRole>();
  const rootIds = new Set<string>();
  if (roots.length > 0) {
    const activeSpaces = new Set(
      (
        await WikiSpace.find({ _id: { $in: roots.map((root) => root.spaceId) }, status: "active" })
          .select("_id")
          .lean()
      ).map((space) => String(space._id))
    );

    let frontier: Array<{ id: Types.ObjectId; role: WikiShareRole }> = [];
    for (const root of roots) {
      if (!activeSpaces.has(String(root.spaceId))) continue;
      const share = root.shares.find((entry) => entry.userId === ctx.userId);
      if (!share) continue;
      const id = String(root._id);
      rootIds.add(id);
      const current = roles.get(id);
      if (!current || shareRank(share.role) > shareRank(current)) roles.set(id, share.role);
      frontier.push({ id: root._id as Types.ObjectId, role: roles.get(id)! });
    }

    for (let depth = 0; frontier.length > 0 && depth < MAX_ANCESTOR_WALK; depth++) {
      const roleOf = new Map(frontier.map((entry) => [String(entry.id), entry.role]));
      const children = await WikiPage.find({
        organizationId: ctx.organizationId,
        parentId: { $in: frontier.map((entry) => entry.id) },
        status: "active",
      })
        .select("_id parentId")
        .lean();
      const next: typeof frontier = [];
      for (const child of children) {
        const id = String(child._id);
        const inherited = roleOf.get(String(child.parentId))!;
        const current = roles.get(id);
        if (current && shareRank(current) >= shareRank(inherited)) continue;
        roles.set(id, inherited);
        next.push({ id: child._id as Types.ObjectId, role: inherited });
      }
      frontier = next;
    }
  }

  const strings = [...roles.keys()];
  return {
    roles,
    rootIds,
    strings,
    objectIds: strings.map((id) => new mongoose.Types.ObjectId(id)),
  };
}

export type WikiReadableScope = {
  spaces: Awaited<ReturnType<typeof readableSpaceIds>>;
  shared: Awaited<ReturnType<typeof sharedPageScope>>;
};

/** Spaces the user can read plus pages shared with them. */
export async function readableWikiScope(ctx: WikiAccessContext): Promise<WikiReadableScope> {
  const [spaces, shared] = await Promise.all([readableSpaceIds(ctx), sharedPageScope(ctx)]);
  return { spaces, shared };
}

/** Mongo clause matching pages in `scope` (combine with status filters). */
export function readablePageClause(scope: WikiReadableScope): Record<string, unknown> {
  if (scope.shared.objectIds.length === 0) return { spaceId: { $in: scope.spaces.objectIds } };
  return { $or: [{ spaceId: { $in: scope.spaces.objectIds } }, { _id: { $in: scope.shared.objectIds } }] };
}

export function scopeIsEmpty(scope: WikiReadableScope): boolean {
  return scope.spaces.objectIds.length === 0 && scope.shared.objectIds.length === 0;
}

export function canReadPageInScope(scope: WikiReadableScope, page: { _id: unknown; spaceId: unknown }): boolean {
  return scope.spaces.roles.has(String(page.spaceId)) || scope.shared.roles.has(String(page._id));
}
