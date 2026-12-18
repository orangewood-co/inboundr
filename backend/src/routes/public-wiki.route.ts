import { Router } from "express";
import { downloadPublicWikiFile, getPublicWikiPage } from "../controllers/wiki.controller";
import { publicReadLimiter } from "../middleware/rate-limit.middleware";

const router = Router();

router.get("/:token", publicReadLimiter, getPublicWikiPage);
router.get("/:token/files", publicReadLimiter, downloadPublicWikiFile);

export default router;
