import mongoose, { type Types } from "mongoose";
import type { OrganizationRequest } from "../middleware/auth.middleware";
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
