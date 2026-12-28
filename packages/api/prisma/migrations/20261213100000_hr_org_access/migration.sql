-- HR data shared within an organization (AIA: HR organization access)

-- Creator FK: SET NULL instead of CASCADE, so deleting a user keeps organization HR data
ALTER TABLE "employees" DROP CONSTRAINT "employees_userId_fkey";

ALTER TABLE "employees" ADD COLUMN     "linkedUserId" UUID,
ADD COLUMN     "organizationId" UUID,
ALTER COLUMN "userId" DROP NOT NULL;

CREATE INDEX "employees_organizationId_idx" ON "employees"("organizationId");

CREATE INDEX "employees_linkedUserId_idx" ON "employees"("linkedUserId");

ALTER TABLE "employees" ADD CONSTRAINT "employees_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "employees" ADD CONSTRAINT "employees_linkedUserId_fkey" FOREIGN KEY ("linkedUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "employees" ADD CONSTRAINT "employees_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: employees created by an active organization admin move into that organization.
-- Employees created by non-admin members stay personal (organizationId NULL).
UPDATE "employees" e SET "organizationId" = u."organizationId"
FROM "users" u
WHERE e."userId" = u."id"
  AND u."organizationId" IS NOT NULL
  AND u."orgMembershipStatus" = 'active'
  AND u."orgRole" = 'admin';
