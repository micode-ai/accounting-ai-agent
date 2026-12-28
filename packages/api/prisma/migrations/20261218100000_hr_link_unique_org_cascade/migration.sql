-- One active card per organization member. The service already checks this; the index closes the race
-- between two concurrent links. Any duplicate left by such a race keeps its earliest card linked.
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM "employees" e
  WHERE e."linkedUserId" IS NOT NULL AND e."deletedAt" IS NULL AND e."organizationId" IS NOT NULL
    AND EXISTS (SELECT 1 FROM "employees" o WHERE o."organizationId" = e."organizationId" AND o."linkedUserId" = e."linkedUserId"
      AND o."deletedAt" IS NULL AND (o."createdAt", o."id") < (e."createdAt", e."id"));
  IF n > 0 THEN RAISE NOTICE 'hr link dedupe: % duplicate card link(s) cleared', n; END IF;
END $$;

UPDATE "employees" e SET "linkedUserId" = NULL
WHERE e."linkedUserId" IS NOT NULL AND e."deletedAt" IS NULL AND e."organizationId" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "employees" o
    WHERE o."organizationId" = e."organizationId" AND o."linkedUserId" = e."linkedUserId" AND o."deletedAt" IS NULL
      AND (o."createdAt", o."id") < (e."createdAt", e."id")
  );

CREATE UNIQUE INDEX "employees_org_linked_user_active_key"
  ON "employees" ("organizationId", "linkedUserId")
  WHERE "linkedUserId" IS NOT NULL AND "deletedAt" IS NULL;

-- Organization HR data goes with its organization. With SET NULL a deleted organization's employees
-- and imports would turn into the uploader's personal records.
ALTER TABLE "employees" DROP CONSTRAINT "employees_organizationId_fkey";
ALTER TABLE "employees" ADD CONSTRAINT "employees_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "hr_imports" DROP CONSTRAINT "hr_imports_organizationId_fkey";
ALTER TABLE "hr_imports" ADD CONSTRAINT "hr_imports_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
