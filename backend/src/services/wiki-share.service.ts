import { randomBytes } from "node:crypto";
import type { Types } from "mongoose";

import { OrganizationMember } from "../models/organization-member.model";
import { WikiPage, WIKI_SHARE_ROLES, type WikiShareRole } from "../models/wiki-page.model";
import { WikiSpace } from "../models/wiki-space.model";
import { createNotificationForRecipient } from "./notification.service";
import { createPresignedViewUrl } from "./storage.service";
import { resolveUsersByIds } from "./user-lookup.service";
import { canEdit, type WikiAccessContext } from "./wiki-access.service";
import { closeWikiCollabConnections } from "./wiki-collab-hub";
import { sanitizeWikiHtml } from "./wiki-content.service";
import { toPublicWikiHtml, wikiFileKeys, wikiHtmlToJson } from "./wiki-doc.service";
import { WikiError, loadPage, requireSpaceEditor, userDirectory } from "./wiki.service";

const MAX_SHARES_PER_PAGE = 100;
const MAX_TREE_WALK = 64;

/**
 * Sharing a Wiki page with people outside its space, and read-only public
 * links. Both are managed by editors of the page's space; people who only
 * have a share can't pass the page on.
 */

async function collectSubtreeIds(organizationId: Types.ObjectId, rootId: Types.ObjectId) {
  const ids: Types.ObjectId[] = [rootId];
  let frontier = [rootId];
  for (let depth = 0; frontier.length > 0 && depth < MAX_TREE_WALK; depth++) {
    const children = await WikiPage.find({ organizationId, parentId: { $in: frontier } }).select("_id").lean();
    frontier = children.map((child) => child._id as Types.ObjectId);
    ids.push(...frontier);
  }
  return ids;
}

/** Shares on the page's ancestors, nearest first (they apply here too). */
async function inheritedShares(organizationId: Types.ObjectId, parentId: Types.ObjectId | null) {
  const result: Array<{ userId: string; role: WikiShareRole; pageId: string; pageTitle: string }> = [];
  let cursor = parentId;
  for (let guard = 0; cursor && guard < MAX_TREE_WALK; guard++) {
    const parent = await WikiPage.findOne({ _id: cursor, organizationId }).select("parentId title shares").lean();
    if (!parent) break;
    for (const share of parent.shares ?? []) {
      result.push({ userId: share.userId, role: share.role, pageId: String(parent._id), pageTitle: parent.title });
    }
    cursor = parent.parentId ?? null;
  }
  return result;
}

/** Path of the public page on the embed (public pages) origin. */
function publicPath(token: string) {
  return `/w/${token}`;
}

export async function getPageSharing(ctx: WikiAccessContext, pageId: unknown) {
  const loaded = await loadPage(ctx, pageId);
  const { page, space } = loaded;
  const canManage = canEdit(loaded.spaceRole);
  const inherited = await inheritedShares(ctx.organizationId, page.parentId ?? null);
  const shares = page.shares ?? [];
  const users = await userDirectory([...shares.map((share) => share.userId), ...inherited.map((share) => share.userId)]);
  const publicEnabled = Boolean(page.publicShare?.enabled && page.publicShare.token);

  return {
    canManage,
    space: {
      // People with only a share don't learn about the space.
      name: loaded.shareRootId ? null : space.name,
      kind: space.kind,
      visibility: space.visibility,
      orgRole: space.orgRole,
      allowPublicLinks: space.allowPublicLinks !== false,
    },
    shares: shares.map((share) => ({
      userId: share.userId,
      role: share.role,
      sharedByUserId: share.sharedByUserId,
      sharedAt: share.sharedAt,
    })),
    inherited,
    publicLink: {
      enabled: publicEnabled && space.allowPublicLinks !== false,
      // Only managers see (and can copy) the link itself.
      path: canManage && publicEnabled && page.publicShare.token ? publicPath(page.publicShare.token) : null,
    },
    users,
  };
}

/** Adds, changes (role) or removes (role null) one person's share. */
export async function setPageShare(
  ctx: WikiAccessContext,
  pageId: unknown,
  input: { userId?: unknown; role?: unknown }
) {
  const loaded = await loadPage(ctx, pageId);
  requireSpaceEditor(loaded);
  const { page } = loaded;

  const userId = typeof input.userId === "string" ? input.userId.trim() : "";
  if (!userId) throw new WikiError("Choose a person", 400);
  const role =
    input.role === null ? null : WIKI_SHARE_ROLES.includes(input.role as WikiShareRole) ? (input.role as WikiShareRole) : undefined;
  if (role === undefined) throw new WikiError("Invalid role", 400);

  const shares = [...(page.shares ?? [])];
  const index = shares.findIndex((share) => share.userId === userId);
  const previous = index >= 0 ? shares[index]! : null;

  if (role === null) {
    if (index < 0) return getPageSharing(ctx, pageId);
    shares.splice(index, 1);
  } else {
    const member = await OrganizationMember.exists({ organizationId: ctx.organizationId, userId });
    if (!member) throw new WikiError("That person isn't in this organization", 400);
    if (index >= 0) {
      shares[index] = { ...shares[index]!, role };
    } else {
      if (shares.length >= MAX_SHARES_PER_PAGE) {
        throw new WikiError(`A page can be shared with up to ${MAX_SHARES_PER_PAGE} people`, 400);
      }
      shares.push({ userId, role, sharedByUserId: ctx.userId, sharedAt: new Date() });
    }
  }

  await WikiPage.updateOne({ _id: page._id }, { $set: { shares } });

  // Losing or narrowing access: open editors reconnect and are checked again.
  if (role === null || (previous?.role === "editor" && role === "viewer")) {
    const subtree = await collectSubtreeIds(ctx.organizationId, page._id as Types.ObjectId);
    closeWikiCollabConnections(subtree.map(String));
  }

  if (role && !previous && userId !== ctx.userId) {
    void (async () => {
      const actor = (await resolveUsersByIds([ctx.userId])).get(ctx.userId);
      const actorName = actor?.name || actor?.email || "A teammate";
      await createNotificationForRecipient({
        organizationId: ctx.organizationId,
        recipientUserId: userId,
        type: "wiki.page.shared",
        title: `${actorName} shared ${page.title || "Untitled"} with you`,
        body: role === "editor" ? "You can edit this page." : "You can view this page.",
        actionUrl: `/wiki/${String(page._id)}`,
        actorUserId: ctx.userId,
        entityType: "wiki_page",
        entityId: String(page._id),
        dedupeKey: `wiki-page-shared-${String(page._id)}-${userId}-${Date.now()}`,
      });
    })().catch((err) => console.error("Failed to notify wiki share:", err));
  }

  return getPageSharing(ctx, pageId);
}

/**
 * Turns the public link on or off, or replaces it (`reset`), which breaks
 * every copy of the old one. Turning it off and on also gives a new link.
 */
export async function setPublicLink(
  ctx: WikiAccessContext,
  pageId: unknown,
  input: { enabled?: unknown; reset?: unknown }
) {
  const loaded = await loadPage(ctx, pageId);
  requireSpaceEditor(loaded);
  const { page, space } = loaded;
  const enabled = input.enabled === true;

  if (enabled) {
    if (space.allowPublicLinks === false) {
      throw new WikiError("Public links are turned off for this space", 403);
    }
    const keep = page.publicShare?.enabled && page.publicShare.token && input.reset !== true;
    await WikiPage.updateOne(
      { _id: page._id },
      {
        $set: {
          publicShare: {
            enabled: true,
            token: keep ? page.publicShare.token : randomBytes(24).toString("base64url"),
            enabledByUserId: ctx.userId,
            enabledAt: new Date(),
          },
        },
      }
    );
  } else {
    await WikiPage.updateOne(
      { _id: page._id },
      { $set: { publicShare: { enabled: false, token: null, enabledByUserId: null, enabledAt: null } } }
    );
  }
  return getPageSharing(ctx, pageId);
}

// ---------------------------------------------------------------------------
// Public (signed-out) reads
// ---------------------------------------------------------------------------

async function loadPublicPage(token: unknown) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{20,64}$/.test(token)) {
    throw new WikiError("This link doesn't work anymore", 404);
  }
  const page = await WikiPage.findOne({
    "publicShare.token": token,
    "publicShare.enabled": true,
    status: "active",
  }).lean();
  if (!page) throw new WikiError("This link doesn't work anymore", 404);
  const space = await WikiSpace.findById(page.spaceId).select("status allowPublicLinks").lean();
  if (!space || space.status !== "active" || space.allowPublicLinks === false) {
    throw new WikiError("This link doesn't work anymore", 404);
  }
  return page;
}

export async function getPublicPage(token: unknown) {
  const page = await loadPublicPage(token);
  const json = wikiHtmlToJson(page.contentHtml);
  const { images } = wikiFileKeys(json);
  const imageUrls = new Map<string, string>();
  await Promise.all(
    images.map(async (key) => {
      try {
        imageUrls.set(key, (await createPresignedViewUrl(key)).url);
      } catch (err) {
        console.error("Failed to sign a public Wiki image:", err);
      }
    })
  );

  const html = sanitizeWikiHtml(toPublicWikiHtml(json, {
    imageUrls,
    fileUrl: (key) => `/api/v1/public/wiki/${token as string}/files?key=${encodeURIComponent(key)}`,
  }));

  return {
    title: page.title,
    icon: page.icon ?? null,
    html,
    lastEditedAt: page.lastEditedAt,
  };
}

/** A signed download URL for a file the public page itself contains (nothing else). */
export async function getPublicFileUrl(token: unknown, key: unknown) {
  const page = await loadPublicPage(token);
  if (typeof key !== "string" || !key) throw new WikiError("File not found", 404);
  const json = wikiHtmlToJson(page.contentHtml);
  const { images, files } = wikiFileKeys(json);
  if (!images.includes(key) && !files.includes(key)) throw new WikiError("File not found", 404);
  // Download under the name the page shows for it.
  let name = key.split("/").pop() ?? "file";
  const findLabel = (node: typeof json): void => {
    if (node.type === "attachmentChip" && node.attrs?.fileKey === key && typeof node.attrs?.label === "string") {
      name = node.attrs.label;
    }
    node.content?.forEach(findLabel);
  };
  findLabel(json);
  return (await createPresignedViewUrl(key, { downloadFileName: name })).url;
}
