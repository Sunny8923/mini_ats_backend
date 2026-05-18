import type { UploadJob } from "@prisma/client";

export type UploadJobDto = ReturnType<typeof serializeUploadJob>;

export function serializeUploadJob(job: UploadJob | null) {
  if (!job) return null;

  const total = job.total ?? 0;
  const processed = job.processed ?? 0;
  const created = job.created ?? 0;
  const duplicate = job.duplicate ?? 0;
  const skipped = job.skipped ?? 0;
  const errorCount = job.error ?? 0;
  const status = job.status ?? "queued";
  const progressPercent =
    total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;
  const isTerminal = status === "completed" || status === "failed";

  return {
    id: job.id,
    tenantId: job.tenantId,
    status,
    total,
    processed,
    created,
    duplicate,
    skipped,
    error: errorCount,
    currentFile: job.currentFile,
    results: Array.isArray(job.results) ? job.results : [],
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    progressPercent,
    isTerminal,
    summary: {
      total,
      processed,
      created,
      duplicate,
      skipped,
      errors: errorCount,
      addedToPool: created,
      successRate: total > 0 ? Math.round((created / total) * 100) : 0,
    },
  };
}
