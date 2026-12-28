# HR data shared within an organization (admin sees all, member sees own)

Part 1 of the HR web section initiative. Parts, each its own PR and usable alone:

1. **This document:** organization-level access to HR data and linking an employee card to an organization member (backend, REST, AI chat tools).
2. Web section `/hr`: employees, contracts, payrolls, paid status, linking UI.
3. wFirma employee import/export (CSV, wFirma "Kadry → Pracownicy" format).
4. wFirma payroll/contract import, after the user provides a real export sample.

## Intent

HR data (employees, contracts, payrolls, absences) is stored per user (`Employee.userId` = whoever created it). In an organization (e.g. the owner and an accountant), others cannot see it. The user wants: the organization admin sees and manages all HR data of the organization; a regular member sees only their own employee card and their own payrolls, read-only. Salaries are sensitive, so a member must never see another person's data, in the web, the REST API or the AI chat.

## Goals

- HR data of an organization is visible to its admin(s), regardless of which admin created it.
- A member sees only the employee card linked to them, plus that employee's contracts, payrolls and absences; read-only.
- Users without an active organization membership keep today's behaviour (only their own data, full control).
- One access rule enforced in one place, used by HRService (all sub-services), REST routes, AI tools and `get_salary_costs`.

## Non-goals

- Web UI (part 2), wFirma import/export (parts 3-4).
- Per-field hiding (a member sees their full own card, including PESEL and bank account: it is their own data).
- Members editing their own data (e.g. requesting a vacation): later.

## Anti-goals

- A member reaching any other person's salary through any path (list, by id, summary, chat, salary totals).
- Existing data disappearing for its creator after the change.

## Approaches

- **A. Organization and linked member stored on the employee (picked).** Add `Employee.organizationId` and `Employee.linkedUserId`; every HR query goes through one access helper. One rule, no way around it; needs a migration that moves existing employees into their creator's organization.
- B. Keep `userId` scope and expand it at query time to all members of the organization. No migration, but the rule is spread over queries, an admin loses employees when their creator leaves the organization, and linking still needs a new field. Rejected.

## Design

### Data

- `Employee.organizationId String? @db.Uuid` (relation to Organization, `onDelete: SetNull`, index). Null = personal data of `userId`.
- `Employee.linkedUserId String? @db.Uuid` (relation to User, `onDelete: SetNull`, index). The organization member this card describes.
- `Employee.userId` stays: creator (audit), and owner of personal (organizationId null) records.
- Migration: add both columns; set `organizationId` of existing employees to their creator's `organizationId` only when the creator is an active **admin** of it. Employees created by non-admin members stay personal (organizationId null) and remain visible and editable to their creator. `linkedUserId` stays null (no guessing). *(Builder-check call.)*
- `Employee.userId` becomes nullable with `onDelete: SetNull` (was `Cascade`): deleting the creator's account must not wipe organization HR data. Personal records (organizationId null) of a deleted user are deleted explicitly in the same step to keep today's behaviour for personal data. *(Builder-check call.)*

### Access helper (`services/hr/hr-access.ts`)

`resolveHrAccess(prisma, userId) → { scope: DataScope, canWrite: boolean, employeeWhere: Prisma.EmployeeWhereInput }` built on the existing `resolveDataScope`:

| Caller | `employeeWhere` (always plus `deletedAt: null`) | `canWrite` |
|---|---|---|
| No active organization | `{ userId, organizationId: null }` | true |
| Organization admin | `{ OR: [{ organizationId: org }, { userId, organizationId: null }] }` | true |
| Organization member | `{ OR: [{ organizationId: org, linkedUserId: userId }, { userId, organizationId: null }] }` | true only for their own personal (organizationId null) records; false for organization records |

Personal records created before joining an organization stay visible and editable to their creator (anti-goal: nothing disappears); they are not shared until moved (moving is out of scope).

`canWrite` is decided **per target record**, not per caller: personal records (organizationId null, userId = caller) are fully writable by their creator, including adding contracts, payrolls and absences to them; organization records only by an organization admin. Creating a new employee while in an organization creates an organization record, so it is admin-only. The helper therefore exposes `employeeWhere` (read filter) and `assertCanWrite(employee)` (per-record check). *(Builder-check call.)*

Aggregates presented as company figures (`get_hr_summary`, the HR source of `get_salary_costs`) use an aggregate filter: in an organization, admins aggregate `organizationId: org` only (no personal records mixed in); members aggregate their own linked card only. *(Builder-check call.)*

All HR reads use `employeeWhere` (contracts, payrolls, absences filter via `employee: employeeWhere`). All writes (create/update/delete/terminate/save payroll/mark paid) require `canWrite` for the target record: a member gets a "only the organization admin can change HR data" error (REST 403 `hr_admin_only`; tools return that message). Not-visible records answer like "not found" (REST 404), never revealing existence.

Creation: in an organization only admins create; `organizationId` = the organization, `userId` = the admin. Without an organization: personal, as today.

### Linking

- Admin sets `linkedUserId` via employee update (REST `PUT /api/hr/employees/:id` field `linkedUserId`, nullable to unlink; AI tool `update_employee` gains `linkedUserEmail`).
- Validation: the linked user must be an active member of the same organization; at most one non-deleted employee per linked user in the organization (else 409 `hr_link_taken`).
- Suggestion: `GET /api/hr/employees/:id/link-suggestion` returns the active organization member whose email equals the employee's email (case-insensitive), or null. Used by part 2; admin only.

### Consumers

- `HRService` and its sub-services (`employee`, `contract`, `payroll`, `absence`, summary): replace the `userId` ownership filters with the helper. The payroll YTD sums keep filtering by `employeeId` (already scoped by the access check on the contract).
- `get_hr_summary` for a member covers only their own card.
- `get_salary_costs` HR source (`salary-costs.sources.ts`): uses `employeeWhere`, so a member's "salary costs" answer only covers their own payrolls; RZiS/KPiR sources unchanged (they are already organization data).
- AI tools keep their names; write tools return the admin-only message for members.

## Decided by the user

- **RZiS and company figures stay visible to all members** (no change): the RZiS is the company's shared report; line B.III and `get_salary_costs` from RZiS/KPiR remain available to members. Accepted that with very few employees this can reveal a salary.
- **Shared conversations are the admin's responsibility:** sharing a chat that contains HR answers is the admin's decision; no filtering of HR tool output in shared chats. The HR access help topic warns about it. AI memory extraction is per user and stays unchanged.

## Left to the builder

File layout inside `services/hr/`, how the helper is passed to sub-services (constructor vs per call), test structure, exact error message wording (localized pl/en/ru like other HR texts).

## Docs

`docs/wiki/hr.md` (access rules), `docs/ORGANIZATIONS_AND_SHARING.md` (HR row), help topic on HR access (pl/en/ru), CHANGELOG, CLAUDE.md HR line.
