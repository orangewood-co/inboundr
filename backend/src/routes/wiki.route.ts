import { Router } from "express";
import {
  archiveWikiSpace,
  importWikiPages,
  streamWikiPageAi,
  getWikiPageSharing,
  listWikiPagesNeedingReview,
  removeWikiPageVerification,
  verifyWikiPage,
  setWikiPageShare,
  setWikiPublicLink,
  createWikiCommentThread,
  deleteWikiComment,
  deleteWikiCommentThread,
  listWikiComments,
  replyWikiComment,
  resolveWikiCommentThread,
  updateWikiComment,
  createWikiPage,
  createWikiSpace,
  createWikiTemplate,
  deleteWikiPage,
  deleteWikiTemplate,
  duplicateWikiPage,
  favoriteWikiPage,
  getWikiBacklinks,
  getWikiNavigation,
  getWikiPage,
  getWikiPageVersion,
  getWikiRecordReferences,
  listWikiPageVersions,
  listWikiTemplates,
  listWikiTrash,
  moveWikiPage,
  restoreWikiPage,
  restoreWikiPageVersion,
  searchWikiPages,
  trashWikiPage,
  unfavoriteWikiPage,
  updateWikiPage,
  updateWikiSpace,
} from "../controllers/wiki.controller";
import {
  requireAuth,
  requireEmployeeModule,
  requireFeature,
  requireOrganization,
} from "../middleware/auth.middleware";
import { aiChatLimiter } from "../middleware/rate-limit.middleware";

const router = Router();

router.use(requireAuth);
router.use(requireOrganization);
router.use(requireFeature("wiki"));
router.use(requireEmployeeModule("wiki"));

router.get("/navigation", getWikiNavigation);
router.get("/search", searchWikiPages);
router.get("/references", getWikiRecordReferences);
router.get("/trash", listWikiTrash);

router.post("/spaces", createWikiSpace);
router.put("/spaces/:spaceId", updateWikiSpace);
router.delete("/spaces/:spaceId", archiveWikiSpace);

router.get("/templates", listWikiTemplates);
router.post("/templates", createWikiTemplate);
router.delete("/templates/:templateId", deleteWikiTemplate);

router.post("/pages", createWikiPage);
router.post("/import", importWikiPages);
router.get("/pages/:pageId", getWikiPage);
router.put("/pages/:pageId", updateWikiPage);
router.delete("/pages/:pageId", deleteWikiPage);
router.post("/pages/:pageId/move", moveWikiPage);
router.post("/pages/:pageId/duplicate", duplicateWikiPage);
router.post("/pages/:pageId/trash", trashWikiPage);
router.post("/pages/:pageId/restore", restoreWikiPage);
router.get("/pages/:pageId/backlinks", getWikiBacklinks);
router.get("/pages/:pageId/versions", listWikiPageVersions);
router.get("/pages/:pageId/versions/:versionId", getWikiPageVersion);
router.post("/pages/:pageId/versions/:versionId/restore", restoreWikiPageVersion);
router.put("/pages/:pageId/favorite", favoriteWikiPage);
router.delete("/pages/:pageId/favorite", unfavoriteWikiPage);

// Each call incurs LLM cost; limited per user like Chat.
router.post("/pages/:pageId/ai", aiChatLimiter, streamWikiPageAi);

router.get("/verification/review", listWikiPagesNeedingReview);
router.put("/pages/:pageId/verification", verifyWikiPage);
router.delete("/pages/:pageId/verification", removeWikiPageVerification);
router.get("/pages/:pageId/sharing", getWikiPageSharing);
router.put("/pages/:pageId/sharing/people", setWikiPageShare);
router.put("/pages/:pageId/sharing/public", setWikiPublicLink);

router.get("/pages/:pageId/comments", listWikiComments);
router.post("/pages/:pageId/comments", createWikiCommentThread);
router.post("/pages/:pageId/comments/:threadId/replies", replyWikiComment);
router.post("/pages/:pageId/comments/:threadId/resolve", resolveWikiCommentThread);
router.delete("/pages/:pageId/comments/:threadId", deleteWikiCommentThread);
router.put("/pages/:pageId/comments/:threadId/replies/:commentId", updateWikiComment);
router.delete("/pages/:pageId/comments/:threadId/replies/:commentId", deleteWikiComment);

export default router;
