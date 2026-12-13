# HR Organization Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** HR data is shared within an organization: admins see and manage all of it, a member sees only the employee card linked to them (read-only), users without an organization keep today's behaviour.

**Architecture:** `Employee` gets `organizationId` and `linkedUserId`. One helper, `resolveHrAccess(prisma, userId)`, turns the caller into an `HrAccess` (read filter, aggregate filter, per-record write check, create data). The `HRService` facade keeps its `userId` signatures (routes and tools unchanged), resolves `HrAccess` once per call and passes it to the sub-services, which take `access` instead of `userId`.

**Tech Stack:** TypeScript, Express, Prisma 5 / PostgreSQL, Zod, Jest, supertest, LangChain tools.

**Spec:** `docs/superpowers/specs/2026-12-13-hr-org-access-design.md`

## Global Constraints

- Base branch `development`; branch `feat/hr-org-access`. Commit messages and GitHub text in English, no attribution lines.
- Not-visible records behave as "not found" (REST 404, tool "not found" text); never reveal existence.
- Member write attempt on an organization record: REST 403 `{ error: 'hr_admin_only' }`; tools return the localized `hr.adminOnly` text.
- Linking errors: 409 `hr_link_taken` (another non-deleted employee in the organization is linked to that user), 400 `hr_link_invalid` (target is not an active member of the same organization).
- Organization figures (`get_hr_summary`, HR source of `get_salary_costs`): admins aggregate `organizationId: org` only; members their linked card only; no organization: own personal records.
- Lint treats unused variables (even `_x`) as errors: do not destructure-and-drop.
- Multi-line edits: files use CRLF; prefer the Edit tool.
- Migrations run on deploy (`prisma migrate deploy` in `scripts/deploy.sh`); verify each migration against the schema on a throwaway Postgres (`docker run -d --rm --name aia-shadow-pg -e POSTGRES_PASSWORD=shadow -p 55432:5432 postgres:16-alpine`, then `npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url postgresql://postgres:shadow@localhost:55432/postgres`); the only accepted output is the three pre-existing drifts (`org_prompt_shortcuts` FK, `organizations.id` and `telegram_links.id` defaults).

## Review Focus

1. Employee search (`getEmployees` with `search`) already uses `where.OR`; combining it with the access filter's `OR` must not widen access (use `AND: [access.employeeWhere, searchFilter]`). Test in Task 3.
2. A member requesting a colleague's payroll/contract/absence **by id** gets null/404, not the record. Tests in Task 4.
3. A user who leaves the organization (membership no longer active) loses access to organization records but keeps their personal ones. Test in Task 2.
4. An admin linking the same member to a second employee gets `hr_link_taken`; unlinking (`null`) always works. Tests in Task 3.
5. A member's `get_salary_costs` HR level counts only their own payrolls, never colleagues'. Test in Task 6.

---

### Task 1: Schema, migration, personal-data cleanup on account deletion

**Files:**
- Modify: `packages/api/prisma/schema.prisma` (models `Employee`, `User`, `Organization`)
- Create: `packages/api/prisma/migrations/20261213100000_hr_org_access/migration.sql`
- Modify: `packages/api/src/services/admin.service.ts:265` (before `user.delete`)
- Test: `packages/api/src/services/__tests__/admin.service.delete-user-hr.test.ts` (or extend the existing admin service test if one covers delete)

**Interfaces:**
- Produces: `Employee.organizationId String?`, `Employee.linkedUserId String?`, `Employee.userId String?` (nullable). Relations: `user User? @relation("EmployeeCreator", ..., onDelete: SetNull)`, `linkedUser User? @relation("EmployeeLinkedUser", ..., onDelete: SetNull)`, `organization Organization? @relation(..., onDelete: SetNull)`. Back-relations: `User.employees Employee[] @relation("EmployeeCreator")`, `User.linkedEmployees Employee[] @relation("EmployeeLinkedUser")`, `Organization.employees Employee[]`. Indexes: `@@index([organizationId])`, `@@index([linkedUserId])`.

- [ ] **Step 1: Write the failing test** — deleting a user removes their personal employees (organizationId null) and leaves organization employees:

```ts
it('deletes personal HR records of the deleted user, keeps organization ones', async () => {
  // prisma mock: employee.deleteMany resolves, user.delete resolves
  await service.deleteUser({ adminId: 'a1', targetUserId: 'u1' /* plus whatever the method requires */ });
  expect(prisma.employee.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1', organizationId: null } });
  expect(prisma.employee.deleteMany.mock.invocationCallOrder[0])
    .toBeLessThan(prisma.user.delete.mock.invocationCallOrder[0]);
});
```
(Read `admin.service.ts` around line 265 for the method name and params; mirror its existing tests' prisma mock.)

- [ ] **Step 2: Run it** — `npx jest <test path>` → FAIL (`deleteMany` not called).
- [ ] **Step 3: Implement** — schema changes above; in `admin.service.ts` call `prisma.employee.deleteMany({ where: { userId: targetUserId, organizationId: null } })` right before `user.delete` (same transaction if the method uses one). Migration SQL: add the two columns, make `userId` nullable, replace the `userId` FK with `ON DELETE SET NULL`, add the two FKs and indexes, then backfill:

```sql
UPDATE "employees" e SET "organizationId" = u."organizationId"
FROM "users" u
WHERE e."userId" = u."id" AND u."organizationId" IS NOT NULL
  AND u."orgMembershipStatus" = 'active' AND u."orgRole" = 'admin';
```
(Check the real table/column/FK names in earlier migrations and with `prisma migrate diff`; generate the DDL with `npx prisma migrate diff --from-migrations ... --to-schema-datamodel ... --script` against the shadow DB and append the backfill.)
- [ ] **Step 4: Verify** — `npx prisma generate`, the test passes, the shadow-DB diff shows only the three pre-existing drifts, `npx tsc --noEmit -p .` clean (fix compile errors from `userId` becoming nullable with the minimum change; behaviour changes come in later tasks).
- [ ] **Step 5: Commit** — `feat(api): employee organization and linked member columns`.

### Task 2: Access helper

**Files:**
- Create: `packages/api/src/services/hr/hr-access.ts`
- Test: `packages/api/src/services/hr/__tests__/hr-access.test.ts`

**Interfaces:**
- Consumes: `resolveDataScope(prisma, userId): Promise<DataScope>` from `services/scope.ts`.
- Produces:

```ts
export interface HrAccess {
  userId: string;
  organizationId: string | null;      // active membership only
  isOrgAdmin: boolean;
  employeeWhere: Prisma.EmployeeWhereInput;   // read filter, includes deletedAt: null
  aggregateWhere: Prisma.EmployeeWhereInput;  // company figures, includes deletedAt: null
  canCreate: boolean;                          // false for a non-admin member of an organization
  createData: { userId: string; organizationId: string | null };
  canWrite(employee: { userId: string | null; organizationId: string | null }): boolean;
}
export async function resolveHrAccess(prisma: PrismaClient, userId: string): Promise<HrAccess>;
export function buildHrAccess(userId: string, scope: DataScope): HrAccess; // pure, used by tests
export class HrAdminOnlyError extends Error { readonly code = 'hr_admin_only'; }
export class HrLinkError extends Error { constructor(readonly code: 'hr_link_taken' | 'hr_link_invalid') }
```

- [ ] **Step 1: Write failing tests** for `buildHrAccess`:
  - no organization (`{ type: 'user', id: 'u1', isOrgAdmin: false }`): `employeeWhere` = `{ deletedAt: null, userId: 'u1', organizationId: null }`; `aggregateWhere` equal; `canCreate` true; `createData` `{ userId: 'u1', organizationId: null }`; `canWrite({ userId: 'u1', organizationId: null })` true; `canWrite({ userId: 'u2', organizationId: null })` false.
  - admin of `o1`: `employeeWhere` = `{ deletedAt: null, OR: [{ organizationId: 'o1' }, { userId: 'u1', organizationId: null }] }`; `aggregateWhere` = `{ deletedAt: null, organizationId: 'o1' }`; `createData` `{ userId: 'u1', organizationId: 'o1' }`; `canWrite` true for `{ userId: 'u9', organizationId: 'o1' }`, false for `{ userId: 'u9', organizationId: 'o2' }`.
  - member of `o1`: `employeeWhere` = `{ deletedAt: null, OR: [{ organizationId: 'o1', linkedUserId: 'u1' }, { userId: 'u1', organizationId: null }] }`; `aggregateWhere` = `{ deletedAt: null, organizationId: 'o1', linkedUserId: 'u1' }`; `canCreate` false; `canWrite({ userId: 'u1', organizationId: 'o1' })` false; `canWrite({ userId: 'u1', organizationId: null })` true.
  - `resolveHrAccess` with a user whose membership is not `active` behaves as "no organization" (Review Focus 3).
- [ ] **Step 2: Run** — FAIL (module missing).
- [ ] **Step 3: Implement** `hr-access.ts`.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** — `feat(api): HR access helper (organization admin, linked member, personal)`.

### Task 3: Employees under the access rule, linking, suggestion

**Files:**
- Modify: `packages/api/src/services/hr/employee.service.ts`, `packages/api/src/services/hr/hr.service.ts`, `packages/api/src/types/hr.types.ts` (`UpdateEmployeeSchema` gets `linkedUserId: z.string().uuid().nullable().optional()`)
- Test: `packages/api/src/services/hr/__tests__/employee-access.test.ts`

**Interfaces:**
- Consumes: `HrAccess`, `HrAdminOnlyError`, `HrLinkError` (Task 2).
- Produces (sub-service, first param `access`):
  - `getEmployees(access, filters)`, `getEmployeeById(access, id)`, `createEmployee(access, data)` (throws `HrAdminOnlyError` when `!access.canCreate`; uses `access.createData`), `updateEmployee(access, id, data)` (null if not visible; `HrAdminOnlyError` if `!access.canWrite(existing)`; `linkedUserId` handled by `linkEmployee`), `deleteEmployee(access, id)` (same checks).
  - `linkEmployee(access, employeeId, linkedUserId: string | null)`: admin of the employee's organization only; target must be an active member of that organization (`HrLinkError('hr_link_invalid')`); no other non-deleted employee of the organization linked to the same user (`HrLinkError('hr_link_taken')`); `null` unlinks.
  - `getLinkSuggestion(access, employeeId): Promise<{ userId: string; email: string; name: string | null } | null>`: admin only; active member of the organization whose email equals the employee email, case-insensitive.
  - `findOrgMemberByEmail(access, email)`: same lookup, for the chat tool.
  - Facade `HRService`: every public method keeps `(userId, ...)`, resolves `resolveHrAccess(this.prisma, userId)` and delegates; add `linkEmployee(userId, employeeId, linkedUserId)`, `getLinkSuggestion(userId, employeeId)`, `findOrgMemberByEmail(userId, email)`.

- [ ] **Step 1: Write failing tests** (prisma mocks, `buildHrAccess` for access objects):
  - `getEmployees` with `search: 'Jan'` as member passes `where: { AND: [access.employeeWhere, { OR: [/* existing search fields */] }] }` (Review Focus 1).
  - member `createEmployee` throws `HrAdminOnlyError`; admin create writes `userId: 'u1', organizationId: 'o1'`.
  - member `updateEmployee` on their linked organization card throws `HrAdminOnlyError`; on a not-visible id returns null.
  - `linkEmployee`: target in another organization → `hr_link_invalid`; second employee for the same user → `hr_link_taken`; `null` → update with `linkedUserId: null` (Review Focus 4).
  - `getLinkSuggestion` matches `JAN@x.pl` to member `jan@x.pl`; member caller → `HrAdminOnlyError`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; existing HR tests still pass after their call sites move to `access` (update them to build access with `buildHrAccess('u1', { type: 'user', id: 'u1', isOrgAdmin: false })`).
- [ ] **Step 5: Commit** — `feat(api): employees follow organization access; link employee to member`.

### Task 4: Contracts, payroll, absences, summary under the access rule

**Files:**
- Modify: `packages/api/src/services/hr/contract.service.ts`, `payroll.service.ts`, `absence.service.ts`, `hr.service.ts` (summary)
- Test: `packages/api/src/services/hr/__tests__/hr-records-access.test.ts`; update `payroll.service.test.ts`, `hr-ownership.test.ts`

**Interfaces:**
- Consumes: `HrAccess` (Task 2); facade pattern from Task 3.
- Produces: sub-service methods take `access` instead of `userId`; reads filter `employee: access.employeeWhere`; writes (create/update/terminate contract, calculate is read, save/delete/mark-paid payroll, create/update/delete absence) load the employee and throw `HrAdminOnlyError` when `!access.canWrite(employee)`; `getVacationBalance` is a read. `getHRSummary(access)` uses `access.aggregateWhere`.

- [ ] **Step 1: Write failing tests:**
  - member `getPayrollRecords` passes `where.employee` = member `employeeWhere`; member `markPayrollPaid` on a visible own record throws `HrAdminOnlyError`; on a colleague's id (`findFirst` → null) returns null (Review Focus 2).
  - member `getContractById`/`updateContract` on colleague id → null; admin `createContract` for an organization employee works; member `createAbsence` for their linked organization card → `HrAdminOnlyError`.
  - admin `getHRSummary` counts with `employee: { deletedAt: null, organizationId: 'o1' }` (no personal records).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — `npx jest src/services/hr` PASS.
- [ ] **Step 5: Commit** — `feat(api): contracts, payroll, absences and summary follow organization access`.

### Task 5: REST routes

**Files:**
- Modify: `packages/api/src/routes/hr.routes.ts`
- Test: `packages/api/src/routes/__tests__/hr.routes.access.test.ts` (pattern: `hr.routes.payroll-paid.test.ts`)

**Interfaces:**
- Consumes: facade methods (Tasks 3-4), `HrAdminOnlyError`, `HrLinkError`.
- Produces: one error mapper used by every HR route: `HrAdminOnlyError` → 403 `{ error: 'hr_admin_only' }`, `HrLinkError` → `hr_link_taken` 409 / `hr_link_invalid` 400. `PUT /employees/:id` with `linkedUserId` calls `linkEmployee` (alone or together with other fields). New `GET /employees/:id/link-suggestion` → 200 `{ suggestion }` (null allowed), 403 for members.

- [ ] **Step 1: Write failing tests:** member `POST /employees` → 403 `hr_admin_only`; `PUT /employees/e1 { linkedUserId: 'u2' }` → `linkEmployee('u1','e1','u2')` and 200; `hr_link_taken` → 409; `GET /employees/e1/link-suggestion` → 200 with the service value; member → 403.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** — `feat(api): HR routes map access errors; employee linking endpoints`.

### Task 6: AI tools and salary costs

**Files:**
- Modify: `packages/api/src/services/ai-chat/tools/hr-*.tools.ts` (write tools catch `HrAdminOnlyError`), `hr-employees.tools.ts` (`update_employee` gains `linkedUserEmail: z.string().email().nullable().optional()`; empty string or explicit unlink → null), `packages/api/src/i18n/locales/{en,pl,ru}.json` (`hr.adminOnly`, `hr.linked`, `hr.unlinked`, `hr.linkTaken`, `hr.linkInvalid`, `hr.memberNotFound`), `packages/api/src/services/year-result/salary-costs.sources.ts`, `salary-costs.instance.ts`
- Test: `packages/api/src/services/ai-chat/__tests__/hr-access-tools.test.ts`; update `salary-costs.sources.test.ts`

**Interfaces:**
- Consumes: facade `findOrgMemberByEmail`, `linkEmployee` (Task 3); `resolveHrAccess` (Task 2).
- Produces: `SalaryCostsSourceDeps` gains `hrAccessFor(userId): Promise<{ aggregateWhere: Prisma.EmployeeWhereInput }>`; `hr()` queries `payrollRecord.findMany({ where: { employee: access.aggregateWhere, period: { startsWith: `${year}-` } } })`.

- [ ] **Step 1: Write failing tests:** a write tool (e.g. `save_payroll_record`) whose service throws `HrAdminOnlyError` returns the `adminOnly` text; `update_employee` with `linkedUserEmail: 'jan@x.pl'` resolves the member and calls `linkEmployee(userId, id, memberId)`; unknown email → `memberNotFound` text; `hr()` source uses `employee: aggregateWhere` from `hrAccessFor` (Review Focus 5: member aggregateWhere includes `linkedUserId`).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; full API suite `npx jest` green; `npx tsc --noEmit -p .` clean; `npx eslint src --ext .ts` 0 errors.
- [ ] **Step 5: Commit** — `feat(api): HR chat tools and salary costs follow organization access`.

### Task 7: Docs and help

**Files:**
- Modify: `docs/wiki/hr.md` (access table, linking, deletion), `docs/ORGANIZATIONS_AND_SHARING.md` (HR row: admin all / member own linked card), `CHANGELOG.md` (Unreleased), `CLAUDE.md` (HR line in Key Patterns), `docs/AI_AGENTS.md` (`update_employee` linkedUserEmail)
- Modify: `packages/api/src/data/help-topics/{meta,en,pl,ru}.json` — new topic `hr-access` (category `organization`): who sees what, how the admin links a member (chat: "link employee Jan to jan@firma.pl"), warning that sharing a chat with HR answers shows them to members, RZiS stays visible to all members.

- [ ] **Step 1:** Append the help topic keeping existing entries byte-identical (append to the JSON arrays; validate with `npx tsx -e "import { helpTopics } from './src/data/help-topics.data'; console.log(helpTopics.length)"` → previous count + 1).
- [ ] **Step 2:** Update the docs.
- [ ] **Step 3: Commit** — `docs: HR organization access, linking, help topic`.
