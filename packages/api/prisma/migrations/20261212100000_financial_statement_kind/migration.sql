-- CreateEnum
CREATE TYPE "FinancialStatementKind" AS ENUM ('annual', 'interim');

-- AlterTable
ALTER TABLE "financial_statements" ADD COLUMN     "kind" "FinancialStatementKind" NOT NULL DEFAULT 'annual',
ADD COLUMN     "rawFile" BYTEA,
ALTER COLUMN "rawXml" DROP NOT NULL;
