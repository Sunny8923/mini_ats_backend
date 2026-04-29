import { Response } from "express";
import { TenantRequest } from "../../middlewares/tenant.middleware";
import * as jobService from "./job.service";
import {
  AppError,
  handleControllerError,
  parseTopK,
  sendSuccess,
} from "../../utils/apiResponse";

export const createJob = async (req: TenantRequest, res: Response) => {
  try {
    const job = await jobService.createJob(req.body);
    return sendSuccess(res, job, "Job created", 201);
  } catch (error: any) {
    console.error("JOB_CREATE_ERROR", error);
    return handleControllerError(res, error, "JOB_CREATE_FAILED", "Job creation failed");
  }
};

export const uploadJob = async (req: TenantRequest, res: Response) => {
  try {
    const file = req.file as Express.Multer.File | undefined;
    if (!file) {
      return handleControllerError(
        res,
        new AppError(400, "VALIDATION_ERROR", "No job document uploaded"),
        "VALIDATION_ERROR",
        "No job document uploaded",
      );
    }

    const job = await jobService.createJobFromDocument({
      originalname: file.originalname,
      buffer: file.buffer,
      mimetype: file.mimetype,
    });

    return sendSuccess(res, job, "Job document parsed", 201);
  } catch (error: any) {
    console.error("JOB_UPLOAD_ERROR", error);
    return handleControllerError(res, error, "JOB_UPLOAD_FAILED", "Job upload failed");
  }
};

export const getJobs = async (_req: TenantRequest, res: Response) => {
  try {
    const jobs = await jobService.getJobs();
    return sendSuccess(res, jobs, "Jobs fetched");
  } catch (error) {
    console.error("JOB_LIST_ERROR", error);
    return handleControllerError(res, error, "JOB_LIST_FAILED", "Failed to fetch jobs");
  }
};

export const getJobById = async (req: TenantRequest, res: Response) => {
  try {
    const job = await jobService.getJobById(String(req.params.jobId));
    if (!job) {
      return handleControllerError(
        res,
        new AppError(404, "JOB_NOT_FOUND", "Job not found"),
        "JOB_NOT_FOUND",
        "Job not found",
      );
    }

    return sendSuccess(res, job, "Job fetched");
  } catch (error) {
    console.error("JOB_GET_ERROR", error);
    return handleControllerError(res, error, "JOB_GET_FAILED", "Failed to fetch job");
  }
};

export const matchCandidates = async (req: TenantRequest, res: Response) => {
  try {
    const result = await jobService.matchCandidatesForJob(String(req.params.jobId), {
      topK: parseTopK(req.query.topK),
      skills: req.query.skills as string | undefined,
    });

    return sendSuccess(res, result, "Candidates matched");
  } catch (error: any) {
    console.error("JOB_MATCH_ERROR", error);
    return handleControllerError(res, error, "JOB_MATCH_FAILED", "Job matching failed");
  }
};
