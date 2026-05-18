import { Router } from "express";
import * as candidateController from "./candidate.controller";
import { upload, uploadCsv } from "../../middlewares/upload.middleware";
import { ensureTenantContext } from "../../middlewares/tenant.middleware";

const router = Router();

router.post("/", candidateController.createCandidate);
router.post(
  "/upload/resume",
  upload.array("resumes", 20),
  ensureTenantContext,
  candidateController.uploadResumes,
);
router.post(
  "/upload/csv",
  uploadCsv.single("file"),
  ensureTenantContext,
  candidateController.uploadCsv,
);
router.post(
  "/match/jd",
  upload.single("jd"),
  ensureTenantContext,
  candidateController.matchCandidatesWithJobDescription,
);
router.get("/upload/jobs/active", candidateController.getActiveUploadJob);
router.get("/upload/jobs/:jobId", candidateController.getUploadJobStatus);
router.get("/", candidateController.getCandidates);
router.delete("/:id", candidateController.deleteCandidate);

export default router;
