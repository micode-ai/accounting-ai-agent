-- CreateEnum
CREATE TYPE "PlayExternalTransactionKind" AS ENUM ('initial', 'renewal', 'refund');

-- CreateEnum
CREATE TYPE "PlayExternalTransactionStatus" AS ENUM ('pending', 'reported', 'failed');

-- CreateTable
CREATE TABLE "play_alt_billing_tokens" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "externalTransactionToken" TEXT NOT NULL,
    "priceId" TEXT NOT NULL,
    "stripeCheckoutSessionId" TEXT,
    "stripeSubscriptionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "play_alt_billing_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "play_external_transactions" (
    "id" UUID NOT NULL,
    "userId" UUID,
    "tokenId" UUID,
    "kind" "PlayExternalTransactionKind" NOT NULL,
    "externalTransactionId" TEXT NOT NULL,
    "initialExternalTransactionId" TEXT,
    "refundedExternalTransactionId" TEXT,
    "stripeSubscriptionId" TEXT,
    "stripeInvoiceId" TEXT,
    "stripeRefundId" TEXT,
    "fullRefund" BOOLEAN,
    "preTaxMinor" INTEGER NOT NULL,
    "taxMinor" INTEGER NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "regionCode" VARCHAR(2) NOT NULL,
    "transactionTime" TIMESTAMP(3) NOT NULL,
    "status" "PlayExternalTransactionStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "reportedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "play_external_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "play_alt_billing_tokens_stripeCheckoutSessionId_key" ON "play_alt_billing_tokens"("stripeCheckoutSessionId");

-- CreateIndex
CREATE UNIQUE INDEX "play_alt_billing_tokens_stripeSubscriptionId_key" ON "play_alt_billing_tokens"("stripeSubscriptionId");

-- CreateIndex
CREATE INDEX "play_alt_billing_tokens_userId_idx" ON "play_alt_billing_tokens"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "play_external_transactions_externalTransactionId_key" ON "play_external_transactions"("externalTransactionId");

-- CreateIndex
CREATE INDEX "play_external_transactions_status_idx" ON "play_external_transactions"("status");

-- CreateIndex
CREATE INDEX "play_external_transactions_stripeSubscriptionId_idx" ON "play_external_transactions"("stripeSubscriptionId");

-- CreateIndex
CREATE INDEX "play_external_transactions_stripeInvoiceId_idx" ON "play_external_transactions"("stripeInvoiceId");

-- AddForeignKey
ALTER TABLE "play_alt_billing_tokens" ADD CONSTRAINT "play_alt_billing_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "play_external_transactions" ADD CONSTRAINT "play_external_transactions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "play_external_transactions" ADD CONSTRAINT "play_external_transactions_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "play_alt_billing_tokens"("id") ON DELETE SET NULL ON UPDATE CASCADE;

