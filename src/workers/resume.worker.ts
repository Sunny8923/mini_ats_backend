import { Worker } from "bullmq";
import { Prisma } from "@prisma/client";
import { createHash } from "crypto";
import { redisConnection } from "../config/redis";
import { prisma } from "../prisma/client";
import {
  RESUME_UPLOAD_QUEUE_NAME,
  ResumeUploadJobData,
} from "../queues/resume.queue";
import {
  createCandidateFromResumeFileData,
  ResumeFileData,
} from "../modules/candidate/candidate.service";
import { uploadResumeToR2 } from "../utils/uploadToR2";

export const resumeUploadWorker = new Worker<ResumeUploadJobData>(
  RESUME_UPLOAD_QUEUE_NAME,
  async (job) => {
    const { tenantId, uploadJobId, files } = job.data;
    const uploadJob = await prisma.uploadJob.findUnique({
      where: { id: uploadJobId },
    });
    if (!uploadJob || uploadJob.tenantId !== tenantId) {
      throw new Error("Upload job not found for tenant");
    }

    for (let index = 0; index < files.length; index++) {
      const file = files[index];

      await prisma.uploadJob.update({
        where: { id: uploadJobId },
        data: {
          currentFile: file.originalname,
        },
      });

      try {
        const buffer = Buffer.from(file.bufferBase64, "base64");
        const resumeHash = createHash("sha256").update(buffer).digest("hex");
        const existingByHash = await prisma.candidate.findFirst({
          where: { tenantId, resumeHash },
        });

        if (existingByHash) {
          await appendJobResult(uploadJobId, {
            row: index + 1,
            fileName: file.originalname,
            status: "duplicate",
            candidateId: existingByHash.id,
            resumeHash,
            reason: "Duplicate resume hash",
          });

          await prisma.uploadJob.update({
            where: { id: uploadJobId },
            data: {
              processed: { increment: 1 },
              duplicate: { increment: 1 },
            },
          });

          await job.updateProgress({
            current: index + 1,
            total: files.length,
            percentage: Math.round(((index + 1) / files.length) * 100),
          });
          continue;
        }

        const decoded: ResumeFileData = {
          originalname: file.originalname,
          buffer,
          resumeHash,
        };

        const result = await createCandidateFromResumeFileData(decoded, tenantId);
        let resumeUrl = result.candidate.resumeUrl || null;

        if (result.status === "created") {
          resumeUrl = await uploadResumeToR2({
            originalname: file.originalname,
            buffer,
          }).catch(() => null);

          if (resumeUrl) {
            await prisma.candidate.updateMany({
              where: { id: result.candidate.id, tenantId },
              data: { resumeUrl },
            });
          }
        }

        await appendJobResult(uploadJobId, {
          row: index + 1,
          fileName: file.originalname,
          status: result.status,
          candidateId: result.candidate.id,
          resumeHash,
          resumeUrl,
        });

        await prisma.uploadJob.update({
          where: { id: uploadJobId },
          data: {
            processed: { increment: 1 },
            created: { increment: result.status === "created" ? 1 : 0 },
            duplicate: { increment: result.status === "duplicate" ? 1 : 0 },
          },
        });
      } catch (error: any) {
        await appendJobResult(uploadJobId, {
          row: index + 1,
          fileName: file.originalname,
          status: "error",
          error: error?.message || "Resume processing failed",
        });

        await prisma.uploadJob.update({
          where: { id: uploadJobId },
          data: {
            processed: { increment: 1 },
            error: { increment: 1 },
          },
        });
      }

      await job.updateProgress({
        current: index + 1,
        total: files.length,
        percentage: Math.round(((index + 1) / files.length) * 100),
      });
    }

    await prisma.uploadJob.update({
      where: { id: uploadJobId },
      data: {
        status: "completed",
        currentFile: "Completed",
      },
    });
  },
  { connection: redisConnection },
);

resumeUploadWorker.on("failed", async (job, error) => {
  if (!job) return;

  await prisma.uploadJob.update({
    where: { id: job.data.uploadJobId },
    data: {
      status: "failed",
      currentFile: "Failed",
      error: { increment: 1 },
    },
  });

  console.error("Resume worker failed:", error);
});

async function appendJobResult(uploadJobId: string, entry: Record<string, unknown>) {
  const existing = await prisma.uploadJob.findUnique({
    where: { id: uploadJobId },
    select: { results: true },
  });
  const current = Array.isArray(existing?.results)
    ? (existing.results as Prisma.InputJsonValue[])
    : [];
  await prisma.uploadJob.update({
    where: { id: uploadJobId },
    data: {
      results: [...current, entry as Prisma.InputJsonValue] as Prisma.InputJsonValue,
    },
  });
}
