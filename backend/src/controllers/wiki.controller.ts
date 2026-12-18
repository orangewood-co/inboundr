import { Readable } from "node:stream";
import type { Request, Response } from "express";
import type { OrganizationRequest } from "../middleware/auth.middleware";
import { wikiAccessContext } from "../services/wiki-access.service";
import { streamWikiAi } from "../services/wiki-ai.service";
import { importWikiFiles } from "../services/wiki-import.service";
import { hasEffectiveFeature } from "../services/entitlement.service";
import {
  getPageSharing,
  getPublicFileUrl,
  getPublicPage,
  setPageShare,
  setPublicLink,
} from "../services/wiki-share.service";
import {
  listPagesNeedingReview,
  removeVerification,
  verifyPage,
} from "../services/wiki-verification.service";
import {
  addComment,
  createCommentThread,
  deleteComment,
  deleteCommentThread,
  listCommentThreads,
  setThreadResolved,
  updateComment,
} from "../services/wiki-comment.service";
import {
  WikiError,
  archiveSpace,
  createPage,
  createSpace,
  createTemplateFromPage,
  deletePagePermanently,
  deleteTemplate,
  duplicatePage,
  getBacklinks,
  getNavigation,
  getPageDetail,
  getRecordReferences,
  getVersion,
  listTemplates,
  listTrash,
  listVersions,
  movePage,
  restorePage,
  restoreVersion,
  searchPages,
  setFavorite,
  trashPage,
  updatePage,
  updateSpace,
} from "../services/wiki.service";

type WikiContext = ReturnType<typeof wikiAccessContext>;

/** Wraps a service call: builds the access context and maps WikiErrors to HTTP. */
function handle(
  action: string,
  run: (ctx: WikiContext, req: Request) => Promise<unknown>,
  successStatus = 200
) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const ctx = wikiAccessContext(req as OrganizationRequest);
      const result = await run(ctx, req);
      res.status(successStatus).json(result ?? { ok: true });
    } catch (err) {
      if (err instanceof WikiError) {
        res.status(err.statusCode).json({ error: err.message, ...(err.details ?? {}) });
        return;
      }
      console.error(`Wiki: failed to ${action}:`, err);
      res.status(500).json({ error: `Failed to ${action}` });
    }
  };
}

const body = (req: Request) => (req.body ?? {}) as Record<string, unknown>;

export const getWikiNavigation = handle("load the wiki", (ctx) => getNavigation(ctx));

export const createWikiSpace = handle(
  "create the space",
  async (ctx, req) => ({ space: await createSpace(ctx, body(req)) }),
  201
);
export const updateWikiSpace = handle("update the space", async (ctx, req) => ({
  space: await updateSpace(ctx, req.params.spaceId, body(req)),
}));
export const archiveWikiSpace = handle("archive the space", async (ctx, req) => {
  await archiveSpace(ctx, req.params.spaceId);
  return { archived: true };
});

export const createWikiPage = handle(
  "create the page",
  async (ctx, req) => ({ page: await createPage(ctx, body(req)) }),
  201
);
export const getWikiPage = handle("load the page", (ctx, req) => getPageDetail(ctx, req.params.pageId));
export const updateWikiPage = handle("save the page", async (ctx, req) => ({
  page: await updatePage(ctx, req.params.pageId, body(req)),
}));
export const moveWikiPage = handle("move the page", (ctx, req) =>
  movePage(ctx, req.params.pageId, body(req))
);
export const duplicateWikiPage = handle(
  "duplicate the page",
  async (ctx, req) => ({ page: await duplicatePage(ctx, req.params.pageId) }),
  201
);
export const trashWikiPage = handle("move the page to the trash", (ctx, req) =>
  trashPage(ctx, req.params.pageId)
);
export const restoreWikiPage = handle("restore the page", (ctx, req) =>
  restorePage(ctx, req.params.pageId)
);
export const deleteWikiPage = handle("delete the page", (ctx, req) =>
  deletePagePermanently(ctx, req.params.pageId)
);
export const listWikiTrash = handle("load the trash", (ctx) => listTrash(ctx));

export const listWikiPageVersions = handle("load the page history", (ctx, req) =>
  listVersions(ctx, req.params.pageId)
);
export const getWikiPageVersion = handle("load the version", async (ctx, req) => ({
  version: await getVersion(ctx, req.params.pageId, req.params.versionId),
}));
export const restoreWikiPageVersion = handle("restore the version", async (ctx, req) => ({
  page: await restoreVersion(ctx, req.params.pageId, req.params.versionId),
}));

export const getWikiBacklinks = handle("load backlinks", (ctx, req) =>
  getBacklinks(ctx, req.params.pageId)
);
export const getWikiRecordReferences = handle("load wiki references", (ctx, req) =>
  getRecordReferences(ctx, req.query.type, req.query.id)
);
export const searchWikiPages = handle("search the wiki", (ctx, req) =>
  searchPages(ctx, req.query.q, req.query.limit)
);

export const favoriteWikiPage = handle("add the favorite", (ctx, req) =>
  setFavorite(ctx, req.params.pageId, true)
);
export const unfavoriteWikiPage = handle("remove the favorite", (ctx, req) =>
  setFavorite(ctx, req.params.pageId, false)
);


export const listWikiTemplates = handle("load templates", (ctx) => listTemplates(ctx));
export const createWikiTemplate = handle(
  "save the template",
  async (ctx, req) => ({ template: await createTemplateFromPage(ctx, body(req)) }),
  201
);
export const deleteWikiTemplate = handle("delete the template", (ctx, req) =>
  deleteTemplate(ctx, req.params.templateId)
);

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

const param = (req: Request, name: string) => req.params[name] as string;

export const listWikiComments = handle("load comments", (ctx, req) =>
  listCommentThreads(ctx, param(req, "pageId"))
);
export const createWikiCommentThread = handle(
  "add the comment",
  (ctx, req) => createCommentThread(ctx, param(req, "pageId"), body(req)),
  201
);
export const replyWikiComment = handle(
  "add the reply",
  (ctx, req) => addComment(ctx, param(req, "pageId"), param(req, "threadId"), body(req)),
  201
);
export const updateWikiComment = handle("update the comment", (ctx, req) =>
  updateComment(ctx, param(req, "pageId"), param(req, "threadId"), param(req, "commentId"), body(req))
);
export const deleteWikiComment = handle("delete the comment", (ctx, req) =>
  deleteComment(ctx, param(req, "pageId"), param(req, "threadId"), param(req, "commentId"))
);
export const resolveWikiCommentThread = handle("resolve the discussion", (ctx, req) =>
  setThreadResolved(ctx, param(req, "pageId"), param(req, "threadId"), body(req).resolved !== false)
);
export const deleteWikiCommentThread = handle("delete the discussion", (ctx, req) =>
  deleteCommentThread(ctx, param(req, "pageId"), param(req, "threadId"))
);

// ---------------------------------------------------------------------------
// Sharing
// ---------------------------------------------------------------------------

export const getWikiPageSharing = handle("load sharing", (ctx, req) => getPageSharing(ctx, param(req, "pageId")));
export const setWikiPageShare = handle("update sharing", (ctx, req) =>
  setPageShare(ctx, param(req, "pageId"), body(req))
);
export const setWikiPublicLink = handle("update the public link", (ctx, req) =>
  setPublicLink(ctx, param(req, "pageId"), body(req))
);

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export const verifyWikiPage = handle("verify the page", (ctx, req) =>
  verifyPage(ctx, param(req, "pageId"), body(req))
);
export const removeWikiPageVerification = handle("remove the verification", (ctx, req) =>
  removeVerification(ctx, param(req, "pageId"))
);
export const listWikiPagesNeedingReview = handle("load pages to review", (ctx) => listPagesNeedingReview(ctx));

// ---------------------------------------------------------------------------
// Public (no sign-in)
// ---------------------------------------------------------------------------

export async function getPublicWikiPage(req: Request, res: Response): Promise<void> {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex");
    res.json(await getPublicPage(req.params.token));
  } catch (err) {
    if (err instanceof WikiError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    console.error("Wiki: failed to load a public page:", err);
    res.status(500).json({ error: "Failed to load the page" });
  }
}

export async function downloadPublicWikiFile(req: Request, res: Response): Promise<void> {
  try {
    const url = await getPublicFileUrl(req.params.token, req.query.key);
    res.setHeader("Cache-Control", "no-store");
    res.redirect(302, url);
  } catch (err) {
    if (err instanceof WikiError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    console.error("Wiki: failed to serve a public file:", err);
    res.status(500).json({ error: "Failed to load the file" });
  }
}

// ---------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------

/** Streams Markdown for an AI action on a page (summarize, rewrite, draft, ask...). */
export async function streamWikiPageAi(req: Request, res: Response): Promise<void> {
  try {
    const orgReq = req as OrganizationRequest;
    // Writing help uses the same model budget as Chat.
    if (!hasEffectiveFeature(orgReq.organization, "chat")) {
      res.status(403).json({ error: "AI isn't included in your plan" });
      return;
    }
    const webResponse = await streamWikiAi(wikiAccessContext(orgReq), param(req, "pageId"), body(req));
    res.status(webResponse.status);
    webResponse.headers.forEach((value, key) => res.setHeader(key, value));
    if (!webResponse.body) {
      res.end();
      return;
    }
    const stream = Readable.fromWeb(webResponse.body as never);
    stream.on("error", (err) => {
      console.error("Wiki: AI stream failed:", err);
      res.end();
    });
    stream.pipe(res);
  } catch (err) {
    if (err instanceof WikiError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    console.error("Wiki: failed to run AI:", err);
    if (!res.headersSent) res.status(500).json({ error: "AI is unavailable right now" });
  }
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export const importWikiPages = handle("import the pages", (ctx, req) => importWikiFiles(ctx, body(req)), 201);
