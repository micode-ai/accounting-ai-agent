-- CreateEnum
CREATE TYPE "ReminderScopeType" AS ENUM ('user', 'organization');

-- CreateEnum
CREATE TYPE "ReminderStatusValue" AS ENUM ('done', 'paid', 'suggested', 'open');

-- CreateEnum
CREATE TYPE "ReminderStatusSource" AS ENUM ('manual', 'ai_budget');

-- CreateEnum
CREATE TYPE "ReminderRepeat" AS ENUM ('none', 'monthly');

-- CreateTable
CREATE TABLE "reminder_statuses" (
    "id" UUID NOT NULL,
    "scopeType" "ReminderScopeType" NOT NULL,
    "scopeId" UUID NOT NULL,
    "itemKey" TEXT NOT NULL,
    "status" "ReminderStatusValue" NOT NULL,
    "source" "ReminderStatusSource" NOT NULL,
    "evidence" JSONB,
    "dismissedExpenseIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "setByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reminder_statuses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reminder_rule_opt_outs" (
    "id" UUID NOT NULL,
    "scopeType" "ReminderScopeType" NOT NULL,
    "scopeId" UUID NOT NULL,
    "ruleGroup" TEXT NOT NULL,
    "setByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reminder_rule_opt_outs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reminder_hints" (
    "id" UUID NOT NULL,
    "scopeType" "ReminderScopeType" NOT NULL,
    "scopeId" UUID NOT NULL,
    "hintKey" TEXT NOT NULL,
    "dismissedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reminder_hints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "custom_reminders" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "note" VARCHAR(500),
    "date" DATE NOT NULL,
    "repeat" "ReminderRepeat" NOT NULL DEFAULT 'none',
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "custom_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "reminder_statuses_scopeType_scopeId_idx" ON "reminder_statuses"("scopeType", "scopeId");

-- CreateIndex
CREATE UNIQUE INDEX "reminder_statuses_scopeType_scopeId_itemKey_key" ON "reminder_statuses"("scopeType", "scopeId", "itemKey");

-- CreateIndex
CREATE UNIQUE INDEX "reminder_rule_opt_outs_scopeType_scopeId_ruleGroup_key" ON "reminder_rule_opt_outs"("scopeType", "scopeId", "ruleGroup");

-- CreateIndex
CREATE UNIQUE INDEX "reminder_hints_scopeType_scopeId_hintKey_key" ON "reminder_hints"("scopeType", "scopeId", "hintKey");

-- CreateIndex
CREATE INDEX "custom_reminders_userId_deletedAt_idx" ON "custom_reminders"("userId", "deletedAt");

-- AddForeignKey
ALTER TABLE "custom_reminders" ADD CONSTRAINT "custom_reminders_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
