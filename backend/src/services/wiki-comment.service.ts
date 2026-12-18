import { Types } from "mongoose";

import {
  WikiCommentThread,
  type IWikiComment,
  type IWikiCommentAttachment,
  type IWikiCommentThread,
} from "../models/wiki-comment.model";
import { createNotificationForRecipient } from "./notification.service";
import { htmlToPlainText, sanitizeRichTextHtml } from "./rich-text.service";
import { keyBelongsToPrefix } from "./storage.service";
import { resolveUsersByIds } from "./user-lookup.service";
import { canAdminister, canEdit, isValidObjectId, type WikiAccessContext } from "./wiki-access.service";
import { broadcastWikiCommentsChanged } from "./wiki-collab-hub";
import {
  WikiError,
  filterUsersWithSpaceAccess,
  loadPage,
  requireEditor,
  userDirectory,
} from "./wiki.service";

const COMMENT_HTML_MAX_CHARS = 50_000;
const COMMENT_MAX_ATTACHMENTS = 10;
const QUOTE_MAX_CHARS = 500;
const MAX_COMMENTS_PER_THREAD = 500;

type LeanThread = Pick<
  IWikiCommentThread,
  "quote" | "resolved" | "resolvedAt" | "resolvedByUserId" | "createdByUserId" | "lastActivityAt" | "createdAt"
> & { _id: Types.ObjectId; comments: IWikiComment[] };

function serializeThread(thread: LeanThread) {
  return {
    id: String(thread._id),
    quote: thread.quote,
    resolved: thread.resolved,
    resolvedAt: thread.resolvedAt?.toISOString() ?? null,
    resolvedByUserId: thread.resolvedByUserId,
    createdByUserId: thread.createdByUserId,
    createdAt: thread.createdAt.toISOString(),
    lastActivityAt: thread.lastActivityAt.toISOString(),
    comments: thread.comments.map((comment) => ({
      id: String(comment._id),
      authorUserId: comment.authorUserId,
      bodyHtml: comment.bodyHtml,
      attachments: comment.attachments,
      createdAt: comment.createdAt.toISOString(),
      editedAt: comment.editedAt?.toISOString() ?? null,
    })),
  };
}

function threadUserIds(threads: LeanThread[]) {
  const ids = new Set<string>();
  for (const thread of threads) {
    ids.add(thread.createdByUserId);
    if (thread.resolvedByUserId) ids.add(thread.resolvedByUserId);
    for (const comment of thread.comments) ids.add(comment.authorUserId);
  }
  return [...ids];
}

export interface CommentInput {
  bodyHtml?: unknown;
  attachments?: unknown;
}

function normalizeAttachments(value: unknown, organizationId: string): IWikiCommentAttachment[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > COMMENT_MAX_ATTACHMENTS) {
    throw new WikiError(`Attach up to ${COMMENT_MAX_ATTACHMENTS} files`, 400);
  }
  return value.map((item) => {
    const record = (item ?? {}) as Record<string, unknown>;
    const key = typeof record.key === "string" ? record.key.trim() : "";
    const name = typeof record.name === "string" ? record.name.trim() : "";
    const contentType = typeof record.contentType === "string" ? record.contentType.trim() : "";
    const size = Number(record.size ?? 0);
    // Only files this organization uploaded for the Wiki, or a comment could
    // expose another tenant's files.
    if (!key || !name || !contentType || !Number.isFinite(size) || size <= 0 || !keyBelongsToPrefix(key, ["wiki", organizationId])) {
      throw new WikiError("Invalid attachment", 400);
    }
    return { key, name: name.slice(0, 200), contentType: contentType.slice(0, 120), size };
  });
}

/** Validates a comment body; mentions are read from the sanitized HTML, never trusted from the client. */
function parseComment(input: CommentInput, organizationId: string) {
  const raw = typeof input.bodyHtml === "string" ? input.bodyHtml : "";
  if (raw.length > COMMENT_HTML_MAX_CHARS) throw new WikiError("This comment is too long", 400);
  const bodyHtml = sanitizeRichTextHtml(raw).trim();
  const bodyText = htmlToPlainText(bodyHtml).trim();
  const attachments = normalizeAttachments(input.attachments, organizationId);
  const hasImage = /<img\b/i.test(bodyHtml);
  if (!bodyText && !hasImage && attachments.length === 0) {
    throw new WikiError("Write a comment first", 400);
  }
  const mentionedUserIds = [
    ...new Set([...bodyHtml.matchAll(/data-user-id="([^"]+)"/g)].map((match) => match[1] ?? "").filter(Boolean)),
  ].slice(0, 50);
  return { bodyHtml, bodyText, attachments, mentionedUserIds };
}

async function loadThread(pageId: Types.ObjectId, threadId: unknown) {
  if (!isValidObjectId(threadId)) throw new WikiError("Comment not found", 404);
  const thread = await WikiCommentThread.findOne({ _id: threadId, pageId });
  if (!thread) throw new WikiError("Comment not found", 404);
  return thread;
}

async function respond(ctx: WikiAccessContext, thread: LeanThread) {
  return { thread: serializeThread(thread), users: await userDirectory(threadUserIds([thread])) };
}

async function notifyComment(input: {
  ctx: WikiAccessContext;
  loaded: Awaited<ReturnType<typeof loadPage>>;
  thread: LeanThread;
  comment: { bodyText: string; mentionedUserIds: string[] };
  isNewThread: boolean;
}) {
  try {
    const { ctx, loaded, thread, comment } = input;
    const participants = new Set([thread.createdByUserId, ...thread.comments.map((c) => c.authorUserId)]);
    const mentioned = new Set(comment.mentionedUserIds);
    const candidates = [...new Set([...participants, ...mentioned])].filter((id) => id !== ctx.userId);
    const recipients = await filterUsersWithSpaceAccess(ctx.organizationId, loaded.space, candidates, loaded.page);
    if (recipients.length === 0) return;

    const actor = (await resolveUsersByIds([ctx.userId])).get(ctx.userId);
    const actorName = actor?.name || actor?.email || "A teammate";
    const pageTitle = loaded.page.title || "Untitled";
    const pageId = String(loaded.page._id);
    const threadId = String(thread._id);
    const latest = thread.comments[thread.comments.length - 1];
    // Edits notify newly mentioned people only once per edit.
    const dedupeId = latest ? String(latest._id) : `${threadId}-${Date.now()}`;

    await Promise.allSettled(
      recipients.map((recipientUserId) => {
        const wasMentioned = mentioned.has(recipientUserId);
        return createNotificationForRecipient({
          organizationId: ctx.organizationId,
          recipientUserId,
          type: wasMentioned ? "wiki.comment.mention" : "wiki.comment.reply",
          title: wasMentioned
            ? `${actorName} mentioned you in a comment on ${pageTitle}`
            : input.isNewThread
              ? `${actorName} commented on ${pageTitle}`
              : `${actorName} replied on ${pageTitle}`,
          body: comment.bodyText.slice(0, 240) || null,
          actionUrl: `/wiki/${pageId}?comment=${threadId}`,
          actorUserId: ctx.userId,
          entityType: "wiki_page",
          entityId: pageId,
          dedupeKey: `wiki-comment-${dedupeId}-${recipientUserId}`,
        });
      })
    );
  } catch (err) {
    console.error("Failed to notify wiki comment:", err);
  }
}

export async function listCommentThreads(ctx: WikiAccessContext, pageId: unknown) {
  const { page } = await loadPage(ctx, pageId, { allowTrashed: true });
  const threads = (await WikiCommentThread.find({ pageId: page._id })
    .sort({ createdAt: 1 })
    .lean()) as LeanThread[];
  return { threads: threads.map(serializeThread), users: await userDirectory(threadUserIds(threads)) };
}

export interface CreateThreadInput extends CommentInput {
  /** Chosen by the editor, which anchors the comment mark before saving. */
  threadId?: unknown;
  quote?: unknown;
}

export async function createCommentThread(ctx: WikiAccessContext, pageId: unknown, input: CreateThreadInput) {
  const loaded = await loadPage(ctx, pageId);
  // Starting a thread marks the page text, which takes edit access.
  requireEditor(loaded.role);
  if (!isValidObjectId(input.threadId)) throw new WikiError("Invalid comment id", 400);
  const comment = parseComment(input, String(ctx.organizationId));
  const now = new Date();
  const quote = typeof input.quote === "string" ? input.quote.replace(/\s+/g, " ").trim().slice(0, QUOTE_MAX_CHARS) : "";

  let thread;
  try {
    thread = await WikiCommentThread.create({
      _id: new Types.ObjectId(input.threadId),
      organizationId: ctx.organizationId,
      pageId: loaded.page._id,
      quote,
      createdByUserId: ctx.userId,
      lastActivityAt: now,
      comments: [{ ...comment, authorUserId: ctx.userId, createdAt: now, editedAt: null }],
    });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw new WikiError("This comment already exists", 409);
    throw err;
  }
  const lean = thread.toObject() as LeanThread;
  broadcastWikiCommentsChanged(String(loaded.page._id), String(thread._id));
  void notifyComment({ ctx, loaded, thread: lean, comment, isNewThread: true });
  return respond(ctx, lean);
}

export async function addComment(ctx: WikiAccessContext, pageId: unknown, threadId: unknown, input: CommentInput) {
  // Anyone who can read the page can join its discussions.
  const loaded = await loadPage(ctx, pageId);
  const comment = parseComment(input, String(ctx.organizationId));
  const existing = await loadThread(loaded.page._id as Types.ObjectId, threadId);
  if (existing.comments.length >= MAX_COMMENTS_PER_THREAD) {
    throw new WikiError("This discussion is full. Start a new one.", 400);
  }
  const now = new Date();
  const updated = (await WikiCommentThread.findOneAndUpdate(
    { _id: existing._id },
    {
      $push: { comments: { ...comment, authorUserId: ctx.userId, createdAt: now, editedAt: null } },
      // Replying brings a resolved discussion back.
      $set: { lastActivityAt: now, resolved: false, resolvedAt: null, resolvedByUserId: null },
    },
    { returnDocument: "after" }
  ).lean()) as LeanThread | null;
  if (!updated) throw new WikiError("Comment not found", 404);
  broadcastWikiCommentsChanged(String(loaded.page._id), String(updated._id));
  void notifyComment({ ctx, loaded, thread: updated, comment, isNewThread: false });
  return respond(ctx, updated);
}

export async function updateComment(
  ctx: WikiAccessContext,
  pageId: unknown,
  threadId: unknown,
  commentId: unknown,
  input: CommentInput
) {
  const loaded = await loadPage(ctx, pageId);
  const thread = await loadThread(loaded.page._id as Types.ObjectId, threadId);
  const comment = isValidObjectId(commentId) ? thread.comments.find((c) => String(c._id) === commentId) : undefined;
  if (!comment) throw new WikiError("Comment not found", 404);
  if (comment.authorUserId !== ctx.userId) throw new WikiError("You can only edit your own comments", 403);

  const parsed = parseComment(input, String(ctx.organizationId));
  const previousMentions = new Set(comment.mentionedUserIds);
  comment.bodyHtml = parsed.bodyHtml;
  comment.bodyText = parsed.bodyText;
  comment.attachments = parsed.attachments;
  comment.mentionedUserIds = parsed.mentionedUserIds;
  comment.editedAt = new Date();
  await thread.save();

  const lean = thread.toObject() as LeanThread;
  broadcastWikiCommentsChanged(String(loaded.page._id), String(thread._id));
  const newlyMentioned = parsed.mentionedUserIds.filter((id) => !previousMentions.has(id));
  if (newlyMentioned.length > 0) {
    // Only people newly mentioned hear about an edit.
    void notifyComment({
      ctx,
      loaded,
      thread: { ...lean, createdByUserId: ctx.userId, comments: [] },
      comment: { bodyText: parsed.bodyText, mentionedUserIds: newlyMentioned },
      isNewThread: false,
    });
  }
  return respond(ctx, lean);
}

export async function deleteComment(ctx: WikiAccessContext, pageId: unknown, threadId: unknown, commentId: unknown) {
  const loaded = await loadPage(ctx, pageId, { allowTrashed: true });
  const thread = await loadThread(loaded.page._id as Types.ObjectId, threadId);
  const comment = isValidObjectId(commentId) ? thread.comments.find((c) => String(c._id) === commentId) : undefined;
  if (!comment) throw new WikiError("Comment not found", 404);
  if (comment.authorUserId !== ctx.userId && !canAdminister(loaded.role)) {
    throw new WikiError("You can only delete your own comments", 403);
  }

  const remaining = thread.comments.filter((c) => String(c._id) !== commentId);
  broadcastWikiCommentsChanged(String(loaded.page._id), String(thread._id));
  if (remaining.length === 0) {
    await thread.deleteOne();
    return { threadDeleted: true };
  }
  await WikiCommentThread.updateOne({ _id: thread._id }, { $pull: { comments: { _id: comment._id } } });
  const updated = (await WikiCommentThread.findById(thread._id).lean()) as LeanThread | null;
  if (!updated) return { threadDeleted: true };
  return { threadDeleted: false, ...(await respond(ctx, updated)) };
}

export async function setThreadResolved(
  ctx: WikiAccessContext,
  pageId: unknown,
  threadId: unknown,
  resolved: boolean
) {
  const loaded = await loadPage(ctx, pageId);
  const thread = await loadThread(loaded.page._id as Types.ObjectId, threadId);
  if (!canEdit(loaded.role) && thread.createdByUserId !== ctx.userId) {
    throw new WikiError("You have view-only access to this space", 403);
  }
  const updated = (await WikiCommentThread.findOneAndUpdate(
    { _id: thread._id },
    {
      $set: resolved
        ? { resolved: true, resolvedAt: new Date(), resolvedByUserId: ctx.userId }
        : { resolved: false, resolvedAt: null, resolvedByUserId: null },
    },
    { returnDocument: "after" }
  ).lean()) as LeanThread | null;
  if (!updated) throw new WikiError("Comment not found", 404);
  broadcastWikiCommentsChanged(String(loaded.page._id), String(updated._id));
  return respond(ctx, updated);
}

export async function deleteCommentThread(ctx: WikiAccessContext, pageId: unknown, threadId: unknown) {
  const loaded = await loadPage(ctx, pageId, { allowTrashed: true });
  const thread = await loadThread(loaded.page._id as Types.ObjectId, threadId);
  if (thread.createdByUserId !== ctx.userId && !canAdminister(loaded.role)) {
    throw new WikiError("Only the person who started this discussion or a space admin can delete it", 403);
  }
  await thread.deleteOne();
  broadcastWikiCommentsChanged(String(loaded.page._id), String(thread._id));
  return { deleted: true };
}
