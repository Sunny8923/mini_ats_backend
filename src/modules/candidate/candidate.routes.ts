import { Router } from "express";
import * as candidateController from "./candidate.controller";
import { upload, uploadCsv } from "../../middlewares/upload.middleware";

const router = Router();

router.post("/", candidateController.createCandidate);
router.post(
  "/upload/resume",
  upload.array("resumes", 20),
  candidateController.uploadResumes,
);
router.post("/upload/csv", uploadCsv.single("file"), candidateController.uploadCsv);
router.post(
  "/match/jd",
  upload.single("jd"),
  candidateController.matchCandidatesWithJobDescription,
);
router.get("/upload/jobs/:jobId", candidateController.getUploadJobStatus);
router.get("/", candidateController.getCandidates);

export default router;
