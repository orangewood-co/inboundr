import { Router } from "express";
import {
  archiveNdaTemplate,
  correctNdaSigner,
  createNda,
  createNdaTemplate,
  deleteNda,
  duplicateNdaRequest,
  getNda,
  getNdaDocument,
  getNdaSignerLink,
  listNdaTemplates,
  listOrganizationNdas,
  presignNdaUpload,
  previewNdaTemplate,
  remindNdaSigners,
  restoreArchivedNda,
  sendNdaForSignature,
  updateNda,
  updateNdaTemplate,
  voidNdaRequest,
} from "../controllers/nda.controller";
import {
  requireAuth,
  requireEmployeeModule,
  requireFeature,
  requireOrganization,
} from "../middleware/auth.middleware";
import { ndaSignerCorrectionLimiter } from "../middleware/rate-limit.middleware";

const router = Router();

router.use(requireAuth);
router.use(requireOrganization);
router.use(requireFeature("ndas"));
router.use(requireEmployeeModule("ndas"));

router.get("/", listOrganizationNdas);
router.post("/", createNda);

router.get("/templates", listNdaTemplates);
router.post("/templates", createNdaTemplate);
router.post("/templates/preview", previewNdaTemplate);
router.put("/templates/:templateId", updateNdaTemplate);
router.delete("/templates/:templateId", archiveNdaTemplate);

router.post("/uploads/presign", presignNdaUpload);

router.get("/:id", getNda);
router.patch("/:id", updateNda);
router.delete("/:id", deleteNda);
router.post("/:id/restore", restoreArchivedNda);
router.post("/:id/send", sendNdaForSignature);
router.post("/:id/remind", remindNdaSigners);
router.post("/:id/void", voidNdaRequest);
router.post("/:id/duplicate", duplicateNdaRequest);
router.get("/:id/document", getNdaDocument);
router.get("/:id/signers/:signerId/link", getNdaSignerLink);
router.patch("/:id/signers/:signerId", ndaSignerCorrectionLimiter, correctNdaSigner);

export default router;
