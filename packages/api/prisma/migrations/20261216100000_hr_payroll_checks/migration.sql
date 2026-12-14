-- HR payroll checks: re-import changes and covered periods on imports; check state table
ALTER TABLE "hr_imports" ADD COLUMN "changes" JSONB,
ADD COLUMN "periods" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "hr_check_states" (
    "id" UUID NOT NULL,
    "scopeType" "ReminderScopeType" NOT NULL,
    "scopeId" UUID NOT NULL,
    "itemKey" TEXT NOT NULL,
    "dismissedAt" TIMESTAMP(3),
    "dismissedBy" UUID,
    "notifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "hr_check_states_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hr_check_states_scopeType_scopeId_idx" ON "hr_check_states"("scopeType", "scopeId");

-- CreateIndex
CREATE UNIQUE INDEX "hr_check_states_scopeType_scopeId_itemKey_key" ON "hr_check_states"("scopeType", "scopeId", "itemKey");
