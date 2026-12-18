import type { Request, Response } from "express";
import type { OrganizationRequest } from "../middleware/auth.middleware";
import { wikiAccessContext } from "../services/wiki-access.service";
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
  heartbeatPresence,
  leavePresence,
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

export const heartbeatWikiPresence = handle("update presence", (ctx, req) =>
  heartbeatPresence(ctx, req.params.pageId, body(req).editing === true)
);
export const leaveWikiPresence = handle("update presence", async (ctx, req) => {
  await leavePresence(ctx, req.params.pageId);
  return { ok: true };
});

export const listWikiTemplates = handle("load templates", (ctx) => listTemplates(ctx));
export const createWikiTemplate = handle(
  "save the template",
  async (ctx, req) => ({ template: await createTemplateFromPage(ctx, body(req)) }),
  201
);
export const deleteWikiTemplate = handle("delete the template", (ctx, req) =>
  deleteTemplate(ctx, req.params.templateId)
);
