import { Router } from "express";
import {
  acceptConsent,
  declineSigning,
  getSigningDocument,
  getSigningSession,
  submitSignature,
} from "../controllers/public-nda.controller";
import { ndaSigningReadLimiter, ndaSigningWriteLimiter } from "../middleware/rate-limit.middleware";

const router = Router();

router.get("/:token", ndaSigningReadLimiter, getSigningSession);
router.get("/:token/document", ndaSigningReadLimiter, getSigningDocument);
router.post("/:token/consent", ndaSigningWriteLimiter, acceptConsent);
router.post("/:token/sign", ndaSigningWriteLimiter, submitSignature);
router.post("/:token/decline", ndaSigningWriteLimiter, declineSigning);

export default router;
