-- AlterTable
ALTER TABLE "Candidate"
ADD COLUMN     "resumeHash" TEXT,
ADD COLUMN     "resumeEmbedding" JSONB;

-- CreateIndex
CREATE INDEX "Candidate_tenantId_email_idx" ON "Candidate"("tenantId", "email");

-- CreateIndex
CREATE INDEX "Candidate_tenantId_resumeHash_idx" ON "Candidate"("tenantId", "resumeHash");
