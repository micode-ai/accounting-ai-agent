-- The employee filed PIT-2: the monthly tax reduction is applied (default keeps the previous behaviour)
ALTER TABLE "employment_contracts" ADD COLUMN "pit2Filed" BOOLEAN NOT NULL DEFAULT true;
