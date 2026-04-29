-- DropIndex
DROP INDEX IF EXISTS "Candidate_tenantId_email_idx";

-- DropIndex
DROP INDEX IF EXISTS "Candidate_tenantId_resumeHash_idx";

-- CreateIndex
CREATE UNIQUE INDEX "Candidate_tenantId_email_key" ON "Candidate"("tenantId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "Candidate_tenantId_resumeHash_key" ON "Candidate"("tenantId", "resumeHash");
