import { Queue } from "bullmq";
import { redisConnection } from "../config/redis";

export type ResumeUploadJobData = {
  tenantId: string;
  uploadJobId: string;
  files: Array<{
    originalname: string;
    bufferBase64: string;
  }>;
};

export const RESUME_UPLOAD_QUEUE_NAME = "resume-upload";

export const resumeUploadQueue = new Queue<ResumeUploadJobData>(
  RESUME_UPLOAD_QUEUE_NAME,
  {
    connection: redisConnection,
  },
);
