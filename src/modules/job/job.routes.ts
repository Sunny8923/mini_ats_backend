import { Router } from "express";
import { upload } from "../../middlewares/upload.middleware";
import { ensureTenantContext } from "../../middlewares/tenant.middleware";
import * as jobController from "./job.controller";

const router = Router();

router.post("/", jobController.createJob);
router.post("/upload", upload.single("job"), ensureTenantContext, jobController.uploadJob);
router.get("/:jobId/matches", jobController.matchCandidates);
router.get("/:jobId", jobController.getJobById);
router.get("/", jobController.getJobs);

export default router;
