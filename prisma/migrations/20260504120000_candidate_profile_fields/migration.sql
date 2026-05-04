-- AlterTable
ALTER TABLE "Candidate"
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "currentCompany" TEXT,
ADD COLUMN     "totalExperienceYears" DOUBLE PRECISION,
ADD COLUMN     "currentDesignation" TEXT,
ADD COLUMN     "currentLocation" TEXT,
ADD COLUMN     "currentSalary" TEXT,
ADD COLUMN     "department" TEXT,
ADD COLUMN     "expectedSalary" TEXT,
ADD COLUMN     "qualification" TEXT,
ADD COLUMN     "hometown" TEXT,
ADD COLUMN     "industry" TEXT,
ADD COLUMN     "noticePeriodDays" INTEGER,
ADD COLUMN     "pincode" TEXT,
ADD COLUMN     "preferredLocation" TEXT,
ADD COLUMN     "skills" JSONB;
