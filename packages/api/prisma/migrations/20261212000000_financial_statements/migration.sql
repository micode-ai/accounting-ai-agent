-- CreateEnum
CREATE TYPE "FinancialStatementVariant" AS ENUM ('inna', 'mala', 'mikro');

-- CreateEnum
CREATE TYPE "RzisForm" AS ENUM ('porownawczy', 'kalkulacyjny');

-- CreateTable
CREATE TABLE "financial_statements" (
    "id" UUID NOT NULL,
    "scopeType" "ReminderScopeType" NOT NULL,
    "scopeId" UUID NOT NULL,
    "fiscalYear" INTEGER NOT NULL,
    "periodFrom" DATE NOT NULL,
    "periodTo" DATE NOT NULL,
    "variant" "FinancialStatementVariant" NOT NULL,
    "rzisForm" "RzisForm",
    "unitMultiplier" INTEGER NOT NULL,
    "schemaVersion" TEXT,
    "companyName" TEXT,
    "nip" TEXT,
    "nipKey" TEXT NOT NULL,
    "krs" TEXT,
    "revenue" DECIMAL(18,2),
    "operatingResult" DECIMAL(18,2),
    "grossResult" DECIMAL(18,2),
    "netResult" DECIMAL(18,2),
    "totalAssets" DECIMAL(18,2),
    "equity" DECIMAL(18,2),
    "parsed" JSONB NOT NULL,
    "rawXml" TEXT NOT NULL,
    "fileName" VARCHAR(255),
    "uploadedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "financial_statements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "financial_statements_scopeType_scopeId_fiscalYear_idx" ON "financial_statements"("scopeType", "scopeId", "fiscalYear");

-- CreateIndex
CREATE UNIQUE INDEX "financial_statements_scopeType_scopeId_nipKey_periodFrom_pe_key" ON "financial_statements"("scopeType", "scopeId", "nipKey", "periodFrom", "periodTo");

