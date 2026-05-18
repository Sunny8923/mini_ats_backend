import { Response } from "express";
import { TenantRequest } from "../../middlewares/tenant.middleware";
import * as candidateService from "./candidate.service";
import { serializeUploadJob } from "./uploadJob.serializer";
import {
  AppError,
  handleControllerError,
  parseTopK,
  sendSuccess,
} from "../../utils/apiResponse";

export const createCandidate = async (req: TenantRequest, res: Response) => {
  try {
    const { name, email, resumeText } = req.body;

    const candidate = await candidateService.createCandidate({
      name,
      email,
      resumeText,
    });

    return sendSuccess(res, candidate, "Candidate created", 201);
  } catch (error) {
    console.error("CANDIDATE_CREATE_ERROR", error);
    return handleControllerError(
      res,
      error,
      "CANDIDATE_CREATE_FAILED",
      "Candidate creation failed",
    );
  }
};

export const getCandidates = async (req: TenantRequest, res: Response) => {
  try {
    const query = candidateService.parseCandidateListQuery(
      req.query as Record<string, unknown>,
    );
    const result = await candidateService.getCandidates(query);
    return sendSuccess(res, result, "Candidates fetched");
  } catch (error) {
    console.error("CANDIDATE_LIST_ERROR", error);
    return handleControllerError(
      res,
      error,
      "CANDIDATE_LIST_FAILED",
      "Failed to fetch candidates",
    );
  }
};

export const deleteCandidate = async (req: TenantRequest, res: Response) => {
  try {
    const rawId = req.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    const result = await candidateService.deleteCandidate(id ?? "");
    return sendSuccess(res, result, "Candidate deleted");
  } catch (error) {
    console.error("CANDIDATE_DELETE_ERROR", error);
    return handleControllerError(
      res,
      error,
      "CANDIDATE_DELETE_FAILED",
      "Failed to delete candidate",
    );
  }
};

export const uploadResumes = async (req: TenantRequest, res: Response) => {
  try {
    const files = (req.files || []) as Express.Multer.File[];
    const tenantId = req.tenantId;
    if (!files.length) {
      return handleControllerError(
        res,
        new AppError(400, "VALIDATION_ERROR", "No resume files uploaded"),
        "VALIDATION_ERROR",
        "No resume files uploaded",
      );
    }
    if (!tenantId) {
      return handleControllerError(
        res,
        new AppError(401, "AUTH_REQUIRED", "Missing tenant context"),
        "AUTH_REQUIRED",
        "Missing tenant context",
      );
    }

    const job = await candidateService.createResumeUploadJob(files, tenantId);
    return sendSuccess(
      res,
      {
        jobId: job.id,
        status: job.status,
        total: job.total,
      },
      "Resume upload queued",
      202,
    );
  } catch (error: any) {
    console.error("RESUME_UPLOAD_ERROR", error);
    return handleControllerError(res, error, "RESUME_UPLOAD_FAILED", "Resume upload failed");
  }
};

export const uploadCsv = async (req: TenantRequest, res: Response) => {
  try {
    const file = req.file as Express.Multer.File | undefined;
    if (!file) {
      return handleControllerError(
        res,
        new AppError(400, "VALIDATION_ERROR", "No CSV file uploaded"),
        "VALIDATION_ERROR",
        "No CSV file uploaded",
      );
    }

    const result = await candidateService.createCandidatesFromCsv(file);
    return sendSuccess(res, result, "CSV processed");
  } catch (error: any) {
    console.error("CSV_UPLOAD_ERROR", error);
    return handleControllerError(res, error, "CSV_UPLOAD_FAILED", "CSV upload failed");
  }
};

export const matchCandidatesWithJobDescription = async (
  req: TenantRequest,
  res: Response,
) => {
  try {
    const file = req.file as Express.Multer.File | undefined;
    if (!file) {
      return handleControllerError(
        res,
        new AppError(400, "VALIDATION_ERROR", "No job description file uploaded"),
        "VALIDATION_ERROR",
        "No job description file uploaded",
      );
    }

    const topK = parseTopK(req.body?.topK);
    const result = await candidateService.matchCandidatesFromJobDescription(
      {
        originalname: file.originalname,
        buffer: file.buffer,
        mimetype: file.mimetype,
      },
      {
        topK,
        skills: req.body?.skills,
      },
    );

    return sendSuccess(res, result, "Candidates matched");
  } catch (error: any) {
    console.error("JD_MATCH_ERROR", error);
    return handleControllerError(
      res,
      error,
      "JD_MATCH_FAILED",
      "Job description matching failed",
    );
  }
};

export const getUploadJobStatus = async (req: TenantRequest, res: Response) => {
  try {
    const { jobId } = req.params;
    const job = await candidateService.getUploadJobById(String(jobId));
    if (!job) {
      return handleControllerError(
        res,
        new AppError(404, "UPLOAD_JOB_NOT_FOUND", "Upload job not found"),
        "UPLOAD_JOB_NOT_FOUND",
        "Upload job not found",
      );
    }

    return sendSuccess(res, serializeUploadJob(job), "Upload job fetched");
  } catch (error) {
    console.error("UPLOAD_JOB_STATUS_ERROR", error);
    return handleControllerError(
      res,
      error,
      "UPLOAD_JOB_STATUS_FAILED",
      "Failed to fetch upload job status",
    );
  }
};

export const getActiveUploadJob = async (req: TenantRequest, res: Response) => {
  try {
    const tenantId = req.tenantId;
    if (!tenantId) {
      return handleControllerError(
        res,
        new AppError(400, "TENANT_REQUIRED", "Tenant context required"),
        "TENANT_REQUIRED",
        "Tenant context required",
      );
    }

    const job = await candidateService.getActiveResumeUploadJob(tenantId);
    return sendSuccess(
      res,
      job ? serializeUploadJob(job) : null,
      job ? "Active upload job fetched" : "No active upload job",
    );
  } catch (error) {
    return handleControllerError(
      res,
      error,
      "UPLOAD_JOB_ACTIVE_FAILED",
      "Failed to fetch active upload job",
    );
  }
};
