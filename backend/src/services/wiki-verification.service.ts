import type { Types } from "mongoose";

import { OrganizationMember } from "../models/organization-member.model";
import { WikiPage } from "../models/wiki-page.model";
import { WikiSpace } from "../models/wiki-space.model";
import { createNotificationForRecipient } from "./notification.service";
import {
  canAdminister,
  canEdit,
  readablePageClause,
  readableWikiScope,
  scopeIsEmpty,
  type WikiAccessContext,
} from "./wiki-access.service";
import {
  WikiError,
  filterUsersWithSpaceAccess,
  loadPage,
  serializePageSummary,
  serializeVerification,
  userDirectory,
} from "./wiki.service";

/**
 * Verified pages: an owner vouches that a page is current, for a set number
 * of days. When that runs out the page shows as needing review and the owner
 * is told once.
 */

export const WIKI_VERIFICATION_INTERVALS = [7, 30, 90, 180, 365] as const;
const DAY_MS = 24 * 60 * 60 * 1000;
/** "Needs review" also lists pages about to expire. */
const REVIEW_SOON_MS = 3 * DAY_MS;

function normalizeInterval(value: unknown, fallback: number | null): number | null {
  if (value === undefined) return fallback;
  if (value === null) return null;
  const days = Number(value);
  if (!WIKI_VERIFICATION_INTERVALS.includes(days as (typeof WIKI_VERIFICATION_INTERVALS)[number])) {
    throw new WikiError("Choose how long the verification lasts", 400);
  }
  return days;
}

async function respond(pageId: Types.ObjectId) {
  const page = await WikiPage.findById(pageId).select("verification").lean();
  const verification = serializeVerification(page?.verification);
  return {
    verification,
    users: await userDirectory(
      [verification?.ownerUserId ?? "", verification?.verifiedByUserId ?? ""].filter(Boolean)
    ),
  };
}

/** Who may verify: the owner, or editors of the page's space. */
function canVerify(loaded: Awaited<ReturnType<typeof loadPage>>, userId: string) {
  return canEdit(loaded.spaceRole) || (loaded.page.verification?.ownerUserId === userId && canEdit(loaded.role));
}

export interface VerificationInput {
  ownerUserId?: unknown;
  intervalDays?: unknown;
}

/** Verifies the page now (setting or keeping its owner and interval). */
export async function verifyPage(ctx: WikiAccessContext, pageId: unknown, input: VerificationInput = {}) {
  const loaded = await loadPage(ctx, pageId);
  if (!canVerify(loaded, ctx.userId)) {
    throw new WikiError("Only the page owner or editors of its space can verify it", 403);
  }
  const current = loaded.page.verification;

  let ownerUserId = current?.ownerUserId ?? ctx.userId;
  if (input.ownerUserId !== undefined) {
    if (!canEdit(loaded.spaceRole)) throw new WikiError("Only editors of this space can change the owner", 403);
    const candidate = typeof input.ownerUserId === "string" ? input.ownerUserId.trim() : "";
    if (!candidate) throw new WikiError("Choose an owner", 400);
    const allowed = await filterUsersWithSpaceAccess(ctx.organizationId, loaded.space, [candidate], loaded.page);
    if (!allowed.includes(candidate)) throw new WikiError("The owner needs access to this page", 400);
    ownerUserId = candidate;
  }
  const intervalDays = normalizeInterval(input.intervalDays, current?.verifiedAt ? (current.intervalDays ?? null) : 90);

  const now = new Date();
  await WikiPage.updateOne(
    { _id: loaded.page._id },
    {
      $set: {
        verification: {
          ownerUserId,
          verifiedAt: now,
          verifiedByUserId: ctx.userId,
          intervalDays,
          expiresAt: intervalDays ? new Date(now.getTime() + intervalDays * DAY_MS) : null,
          expiryNotifiedAt: null,
        },
      },
    }
  );
  return respond(loaded.page._id as Types.ObjectId);
}

export async function removeVerification(ctx: WikiAccessContext, pageId: unknown) {
  const loaded = await loadPage(ctx, pageId);
  if (!canVerify(loaded, ctx.userId)) {
    throw new WikiError("Only the page owner or editors of its space can change verification", 403);
  }
  await WikiPage.updateOne({ _id: loaded.page._id }, { $set: { verification: null } });
  return respond(loaded.page._id as Types.ObjectId);
}

/** Pages the caller should re-check: ones they own, or in spaces they run, that expired or soon will. */
export async function listPagesNeedingReview(ctx: WikiAccessContext) {
  const scope = await readableWikiScope(ctx);
  if (scopeIsEmpty(scope)) return { pages: [] };
  const adminSpaceIds = [...scope.spaces.roles.entries()]
    .filter(([, role]) => canAdminister(role))
    .map(([id]) => id);

  const pages = await WikiPage.find({
    organizationId: ctx.organizationId,
    status: "active",
    "verification.expiresAt": { $lte: new Date(Date.now() + REVIEW_SOON_MS) },
    $and: [
      readablePageClause(scope),
      { $or: [{ "verification.ownerUserId": ctx.userId }, { spaceId: { $in: adminSpaceIds } }] },
    ],
  })
    .select("spaceId parentId title icon order lastEditedAt updatedByUserId verification")
    .sort({ "verification.expiresAt": 1 })
    .limit(50)
    .lean();

  return {
    pages: pages.map((page) => ({
      ...serializePageSummary(page as Parameters<typeof serializePageSummary>[0]),
      verification: serializeVerification(page.verification),
    })),
    users: await userDirectory(pages.map((page) => page.verification?.ownerUserId ?? "").filter(Boolean)),
  };
}

/** Tells owners about verifications that ran out (once per expiry). Runs hourly. */
export async function notifyExpiredVerifications(): Promise<void> {
  const now = new Date();
  const pages = await WikiPage.find({
    status: "active",
    "verification.expiresAt": { $lte: now },
    "verification.ownerUserId": { $ne: null },
    $or: [
      { "verification.expiryNotifiedAt": null },
      { $expr: { $lt: ["$verification.expiryNotifiedAt", "$verification.expiresAt"] } },
    ],
  })
    .select("organizationId spaceId parentId shares title verification")
    .limit(500)
    .lean();

  for (const page of pages) {
    const ownerUserId = page.verification?.ownerUserId;
    if (!ownerUserId) continue;
    try {
      const space = await WikiSpace.findById(page.spaceId).lean();
      const member = await OrganizationMember.exists({ organizationId: page.organizationId, userId: ownerUserId });
      const stillHasAccess =
        space &&
        space.status === "active" &&
        member &&
        (
          await filterUsersWithSpaceAccess(
            page.organizationId as Types.ObjectId,
            space as Parameters<typeof filterUsersWithSpaceAccess>[1],
            [ownerUserId],
            page
          )
        ).includes(ownerUserId);
      if (stillHasAccess) {
        const pageId = String(page._id);
        await createNotificationForRecipient({
          organizationId: page.organizationId,
          recipientUserId: ownerUserId,
          type: "wiki.page.verification_expired",
          title: `Review ${page.title || "Untitled"}: its verification expired`,
          body: "Check it's still accurate, then verify it again.",
          actionUrl: `/wiki/${pageId}`,
          entityType: "wiki_page",
          entityId: pageId,
          dedupeKey: `wiki-verification-expired-${pageId}-${page.verification?.expiresAt?.getTime() ?? 0}`,
        });
      }
      await WikiPage.updateOne({ _id: page._id }, { $set: { "verification.expiryNotifiedAt": now } });
    } catch (err) {
      console.error(`Failed to notify about Wiki page ${String(page._id)} verification:`, err);
    }
  }
}
