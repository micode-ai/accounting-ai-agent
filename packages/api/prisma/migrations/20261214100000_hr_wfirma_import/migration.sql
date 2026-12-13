-- CreateEnum
CREATE TYPE "RecordSource" AS ENUM ('calculated', 'wfirma');

-- CreateEnum
CREATE TYPE "ContractSource" AS ENUM ('manual', 'wfirma');

-- CreateEnum
CREATE TYPE "HrImportKind" AS ENUM ('employees', 'contracts', 'payroll');

-- CreateEnum
CREATE TYPE "HrImportStatus" AS ENUM ('applied', 'needs_confirmation');

-- DropIndex
DROP INDEX "payroll_records_employeeId_contractId_period_key";

-- AlterTable
ALTER TABLE "employees" ADD COLUMN     "externalSource" TEXT;

-- AlterTable
ALTER TABLE "employment_contracts" ADD COLUMN     "agreedNet" DECIMAL(12,2),
ADD COLUMN     "externalNumber" TEXT,
ADD COLUMN     "source" "ContractSource" NOT NULL DEFAULT 'manual';

-- AlterTable
ALTER TABLE "payroll_records" ADD COLUMN     "externalList" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "paidAmount" DECIMAL(12,2),
ADD COLUMN     "remainingAmount" DECIMAL(12,2),
ADD COLUMN     "source" "RecordSource" NOT NULL DEFAULT 'calculated',
ADD COLUMN     "zusEmployeeTotal" DECIMAL(12,2),
ADD COLUMN     "zusEmployerTotal" DECIMAL(12,2),
ALTER COLUMN "zusEmerytalne" DROP NOT NULL,
ALTER COLUMN "zusRentowe" DROP NOT NULL,
ALTER COLUMN "zusChorobowe" DROP NOT NULL,
ALTER COLUMN "zusZdrowotne" DROP NOT NULL,
ALTER COLUMN "zusEmerytalneEmployer" DROP NOT NULL,
ALTER COLUMN "zusRentoweEmployer" DROP NOT NULL,
ALTER COLUMN "zusWypadkowe" DROP NOT NULL,
ALTER COLUMN "zusFP" DROP NOT NULL,
ALTER COLUMN "zusFGSP" DROP NOT NULL,
ALTER COLUMN "taxBase" DROP NOT NULL,
ALTER COLUMN "incomeTax" DROP NOT NULL;

-- CreateTable
CREATE TABLE "hr_imports" (
    "id" UUID NOT NULL,
    "userId" UUID,
    "organizationId" UUID,
    "kind" "HrImportKind" NOT NULL,
    "fileName" TEXT,
    "status" "HrImportStatus" NOT NULL,
    "summary" JSONB NOT NULL,
    "pendingRows" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "hr_imports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hr_imports_organizationId_createdAt_idx" ON "hr_imports"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "hr_imports_userId_createdAt_idx" ON "hr_imports"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "employment_contracts_employeeId_externalNumber_idx" ON "employment_contracts"("employeeId", "externalNumber");

-- CreateIndex
CREATE UNIQUE INDEX "payroll_records_employeeId_contractId_period_externalList_key" ON "payroll_records"("employeeId", "contractId", "period", "externalList");

-- AddForeignKey
ALTER TABLE "hr_imports" ADD CONSTRAINT "hr_imports_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_imports" ADD CONSTRAINT "hr_imports_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

