import { Router } from "express";
import {
  archiveWikiSpace,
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
  heartbeatWikiPresence,
  leaveWikiPresence,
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
router.post("/pages/:pageId/presence", heartbeatWikiPresence);
router.delete("/pages/:pageId/presence", leaveWikiPresence);

export default router;
