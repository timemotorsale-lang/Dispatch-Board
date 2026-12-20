# Collections architecture implementation — 2026-12-19

Branch: `codex/general-next-refinement`. Baseline inspected: `e387e41a`. This is a staged implementation, not a release certification. The existing `COLLECTIONS_SPEC.md`, build log, deployment instructions, and open questions remain authoritative for the current release. DealerCenter remains the official financial system; the Collections console is operational and the ledger is shadow-only.

## Phase 0–13 delivery matrix

| Phase / outcome | Current milestone | Next acceptance gate |
|---|---|---|
| 0. Baseline and architecture audit | Repository, routes, current models and release boundaries inspected; current gap register below | Owner reviews priorities and existing configuration |
| 1. Critical integrity | Implemented initial hardening: evidence allocation, historical ledger, deterministic imports, reconciliation, automation markers, ownership, recovery and message safeguards | Isolated DB concurrency and scenario suite, signed-in walkthrough, review outstanding risks |
| 2. Account onboarding and ingestion | Partial: existing import and account linking; history dedup strengthened | Original report retention/access; report date validation; reconcile quarantined/duplicate rows; verified Retail DMS handoff without duplicate accounts |
| 3. Daily operations | Partial: existing account queue, next actions, promises; collector filtering and pagination refined | Workday/Daily Priorities integration, follow-up ownership and date visibility, inbox attachments, account navigation/filter context |
| 4. Contact and collections strategy | Partial: logging, templates and restriction checks exist; safety strengthened | Approved organization-specific contact policy, verified provider routing and durable outbox, contact history and consent workflow |
| 5. Payment promises and recovery | Partial: allocation integrity, approved recovery recording and verification tasks | Test real report semantics with sanitized examples; reliable evidence for partial/multiple payments; exception queue; reconciliation of recovery postings |
| 6. Insurance and risk | Existing baseline, not fully audited end-to-end | Verify imported vs staff-confirmed insurance status and stale-data indicators; explicit risk evidence and owner action |
| 7. Extensions, adjustments, approvals | Initial decision/cancellation hardening; DealerCenter posting tasks | Verify separate maker/checker policies and evidence of each actual posting, including unclear import balance changes |
| 8. Contract servicing | Shadow contract/schedule/ledger history corrections | Confirm supported contractual terms, dated revisions, historical replay and import reference policy; no official accounting moves |
| 9. Accounting and payments | Shadow reconciliation gate strengthened | Approved posting interfaces, authoritative payment IDs, receipts, cash balancing, reversals, statements, payoff and import reconciliation; no unapproved provider calls |
| 10. Reporting and management | Visibility and import/readiness indicators refined | Signed-in permission matrix and consistent as-of metrics; export protection and auditability |
| 11. External systems and assisted workflows | Existing adapters remain gated | Verify contracts, tenant routing, provider idempotency/outbox, sandbox credentials and human approval for AI/external actions |
| 12. Customer portal | Not implemented in this milestone | Approved authentication, isolated ownership, approved presentation/communications/payment scope, security tests |
| 13. Cutover and deployment | Explicitly blocked; no automatic source-of-record switch | Two complete monthly cycles of fresh, complete reconciliation, controlled exceptions, test evidence, rollback rehearsal, management approval |

## Requirements and regression evidence for this milestone

| Requirement | Change | Verification target |
|---|---|---|
| A payment cannot satisfy several promises or a future installment | `domain/resolution.ts`, `server/promise-service.ts`: evidence allocation and prior reservations | Multiple overlapping claims, same-day reports, partial and isolated DPD evidence; resolution unit and DB suites |
| Historical ledger remains historically correct | `domain/ledger.ts`, `server/ledger-service.ts`, `server/migration-service.ts` | Future reversal, paid schedule changes, chronological history, ambiguous source references and retry safety; ledger unit suites |
| Never infer financial transactions from ambiguous net balance changes | `server/reconciliation-service.ts` | Legacy inferred movement retained for audit, fails readiness; missing/stale data and nonempty daily coverage |
| A success marker means the job completed | `server/automations.ts`, `server/import-service.ts`, `server/after-import.ts`, `server/home-service.ts` | Exact import ID marker, pending retry, concurrent scheduler and import status; DB suites |
| Only eligible staff may work assigned accounts | `server/account-service.ts`, `server/task-sync.ts`, `server/dashboard-service.ts`, queue and account UI | Active same-org role/grant, assigned-only scope, task reassignment without duplicating or changing completed work |
| Contact and recovery restrictions apply to existing work | `server/recovery-service.ts`, `server/messaging-service.ts`, corresponding UI | Freeze existing recovery, reject stale recipient or unapproved templates, restrict replies, no contact credit for dry run |
| Approval reflects current facts | `server/upgrades-service.ts`, `ui/upgrades-panels.tsx` | Current extension eligibility, explicit decisions, approved cancellation restricted to management, recovery retry protection and verification task |
| Queue presents the next work without hiding rows behind initial page | `domain/queue.ts`, `ui/queue-screen.tsx`, queue page | Owner filter, unassigned filter, pages, contact/follow-up dates; current implementation capped at 10,000 loaded facts |

## Remaining critical gaps / release blockers

- A fully isolated PostgreSQL integration run and authenticated UI walkthrough are required before declaring this milestone ready. Do not use the operational database for fixtures.
- Recipient verification and restriction handling are stronger, but live messaging still lacks a durable provider outbox and verified per-organization inbound routing. Keep SMS/email in dry-run mode.
- Source reports need verified transaction references and data-retention policy; ambiguous payment histories are deliberately rejected. Historical schedule selection currently uses revision creation time, not a separate effective-date field. Persistent cross-session request identity remains open.
- Adjustment/extension/recovery evidence needs an end-to-end posting confirmation workflow. No payment processor, external repo or GPS command, accounting posting, or financial cutover is authorized here.
- Check organization-level locks across all account mutation paths, including flags and recovery/communication. Database race verification and least-privilege testing remain required.
- Where no eligible fallback collector exists, an existing Dispatch task cannot be unassigned because its assignee is required. Surface this as an exception rather than silently picking unrelated staff.
- The queue still loads a bounded set of facts; query-side pagination and filter-aware account previous/next navigation remain open.
- Reconciliation does not allow a free-text note to waive a historical discrepancy; a controlled dated exception workflow is still needed. No automatic change of authoritative record.

## Deployment gates

1. Resolve material findings and run all Collections unit checks and targeted lint/type checks.
2. With an isolated database, run all Collections integration scenarios and role-matrix checks, including simultaneous actions and duplicate retries.
3. Owner walkthrough in the real local app: Collections home, queue (owner and collector), account action history, promise, recovery and approval, import/reconciliation (synthetic fixtures only).
4. Review the exact changed files and outstanding questions; owner approves commit and deployment separately. Do not stage unrelated local environment/configuration changes or generated files.
5. Keep external sending, financial integrations and official ledger cutover disabled until their separate acceptance gates are passed.


## December 20 continuation — internal Collections scope

Owner decision: finish internal operating workflows first. DealerCenter stays authoritative; outbound sending, live payment integrations, portal and financial cutover remain outside this change. The following supersedes the earlier milestone's implementation status, not its release gates.

| Workflow | Delivered in this continuation | Remaining acceptance boundary |
|---|---|---|
| Import and account onboarding (2) | Complete-file validation, duplicate rejection, explicit report-date validation, resumable previews, serialized cancel/commit, private original retrieval and checksum verification | Staff confirm report count/balance (a valid filtered extract still cannot prove completeness); retention and cloud storage policy; verified Retail DMS onboarding and matching |
| Daily operations (3) | Schedule, reschedule, clear/complete a single linked Dispatch follow-up with preserved due date, concurrency checks, no generic carryover clone; queue retains filters and navigation across pages and loads facts in batches without a silent cap | Personal Daily Priorities are not duplicated; query-side derived filter optimization and workload-scale measurement remain |
| Contact/inbox (4) | Secure saved attachment access and explicit pending/unmatched state, retaining role and organization boundaries | Approved contact policy and real provider/webhook/outbox acceptance remain separate |
| Promises, recovery, approvals (5/7/9) | Manager posting-verification worksheet and account evidence; date/reference/reason confirmation, idempotence and matching task closure without changing reported financial state or waiving reconciliation differences | Authentic transaction references, multi-payment source semantics, dated controlled reconciliation exceptions and accounting interface remain open |
| Insurance and risk (6) | Future/expired policy verification guards, imported vs verified evidence and freshness indicators, current coverage task and transparent risk explanation; scheduled follow-up recommendation | Confirm insurance and risk scoring policy (future coverage is treated as not yet effective, with expiring-policy risk weight) |
| Contract servicing (8) | Preserve existing shadow servicing safeguards | Effective-date schedule history/replay, cross-session request identity and contract source semantics need approved data rules |
| Management reporting (10) | Committed report warning, report as-of date, follow-up date links, aligned visible-queue counts, permission-aware import action, audit trail for CSV downloads and explicit export-size bound | Dashboard financial totals include frozen accounts; actionable queue excludes them. Not every KPI is a direct drilldown. Validate real report and collector role UI with owner. |
| Integrations, portal, cutover (11–13) | Existing safeguards remain; no external integration or source-of-record change | Deferred by owner until separate acceptance and deployment decisions |

Verification: independent reviews completed for import, inbox, queue/reporting, follow-up, posting verification and insurance. All new DB integration scenarios passed on a freshly migrated, synthetic-only PostgreSQL database (227 migrations). The first full integration run had 100/102 passing; two legacy test fixtures failed because of the new future-date guard and duplicate role grants. Both fixtures were corrected without weakening validation; all 19 affected tests passed on rerun (102 distinct integration scenarios passed across runs). Final serial isolated integration run: 102/102 passed (14 files; connection pool capped at 3 after the parallel run exhausted available database connections). Final focused unit run: 243/243 (29 files); TypeScript and changed-file ESLint passed. Authenticated Playwright walkthrough attempted on isolated server; first attempt could not clean an existing shared results directory; new output directory resolved that blocker, but Windows denied Edge headless launch before any application assertion. Owner walkthrough is still pending. Do not declare production ready before that review. No operational-data test writes or real provider operations were authorized. No commit, push or deployment in this change.

Review queue: internal Collections continuation, status Needs verification (authenticated walkthrough pending); next decision: owner reviews localhost:3001/collections and approves commit separately. Preserve unrelated local files.

## December 20 — Independent servicing foundation / parallel-run boundary

Owner decision: build Collections as its own servicing console, continue DealerCenter imports, and retain DealerCenter as the financial source of truth until a reconciled parallel run and explicit cutover. External payment/messaging providers and customer portal remain deferred. Do not silently switch the source, post cash, replace contracts, or transmit customer communications.

Implemented in this milestone:
- `/collections/servicing`: scoped servicing coverage, contract and schedule readiness, missing report accounts, next-action links.
- `/collections/onboarding`: manager-reviewed Retail DMS handoffs before import and explicitly corroborated account matching after import. No duplicate balances or automatic contract creation.
- Effective-dated schedule revisions, historical replay, posted-history protection, and durable manual ledger request identity. Additive schema migration; legacy effective dates use recorded creation date, not invented agreement dates.
- Account financial documents: internal shadow statement, supported payoff estimate and verified-source receipt evidence PDFs; audit history, stale-data checks, internal watermark.
- Reconciliation: dated review evidence tied to import snapshot and discrepancy fingerprint; no waiver, stale evidence or inferred financial activity accepted as confirmed closure.
- Daily close: point-in-time recorded versus observed shadow totals, append-only review and stale flag; export for accountant review, not official or mapped GL posting.
- Ownership exceptions: stale collectors and task owners, missing reminders and repair links; no read-side task mutation.
- Recipient-level consent and opt-out, idempotent messaging requests, stale recipient and recovery evidence checks.

Remaining independent-servicing acceptance: a standalone account/contract opening workflow for genuinely new deals without an imported account, verified signed terms and agreed transaction allocation/accrual and payoff policies; authoritative receipt/cash drawer/settlement and official period locks; accountant-approved GL mapping and accounting posting; source evidence remediation, monthly portfolio reconciliation and explicit cutover authorization. Customer portal, live providers, official financial documents and financial authority switch remain deferred. Existing records and production are untouched; independent servicing is not synonymous with cutover readiness.

Review queue: independent servicing foundation, Needs verification (owner walkthrough and final isolated integration verification pending). No commit, merge, push or deployment requested. Previous local changes unrelated to Collections are preserved.

## December 20 — Standalone servicing and controlled integration foundations

Owner direction: the console should operate independently of DealerCenter while continuing imports and a verified parallel run. Build integration foundations now, without enabling live customer/payment actions or changing the financial source of truth. Branch `codex/general-next-refinement`, baseline `5be627a8`, including the preceding uncommitted independent-servicing foundation.

| Area | Implemented in this stage | Acceptance / intentionally deferred |
| --- | --- | --- |
| Standalone signed contracts | Manager opens a separate contract from a canonical customer and vehicle, confirms signed terms and exact schedule preview, records observed payments and returns in an append-only shadow ledger, and may attach to an imported account only with corroborated identity, signed terms and matching imported transaction evidence | Additive schema migration and generated client require verification; standalone accounts and balances are not blended into imported portfolio, cashier, or accounting totals. Unsupported contract terms and mismatched transaction history block attachment. No actual capture or official receipt. |
| Transaction provenance | Manager worksheet binds reviewed source locator, exact amount/date/reference and optional restricted document checksum to immutable ledger entry; corrections and withdrawals invalidate old evidence; inferred net movements cannot qualify as history; prior monthly evidence conservatively becomes stale after later-recorded backdated activity or changed policy | Obtain complete verified DealerCenter history and resolve actual discrepancies. Notes cannot waive the financial comparison. |
| Daily close | Per-cashier/day tender count evidence, processor/Zelle/money-order settlement observations, correction history and review seal tied to current ledger and evidence | Seal is a shadow point-in-time review, not a real period lock or cash settlement. Later activity stales it. |
| Accounting | Accountant-confirmed debit and credit mapping using existing Accounting Console chart, effective-dated revisions, balanced draft journal export only for supported exact allocations and current daily review | No GL submission, tax inference, unsupported charge-off/conversion/adjustment posting or automatic settlement. Accountant must confirm mappings and treatment. |
| Cutover readiness | Manager review register with dated source references, withdrawal, settings/mapping fingerprint and two-month report coverage; open standalone contract indicator | No cutover button or automatic grant. Real policy reviews, complete portfolio including standalone openings, daily close, financial controls, tested rollback and explicit owner decision are required. |
| Provider readiness | Durable synthetic-only outbox, reviewed fixture/mode identity, retries and audit, release lock preventing live provider communications and money movement | Verify per-tenant routing, credential storage, provider-specific contracts, delivery/settlement reconciliation, durable approved-live transport and cutover readiness before real activation. Existing stored messages remain accessible. |
| Customer portal | Staff-only entitlement readiness/revocation, canonical ownership and contact scope, separate future session digest boundary; public portal and sessions hard disabled | Customer OTP/invite delivery, verified customer authentication, separate session persistence, security review, approved financial presentation and payment processor remain activation requirements. |

Review from Servicing (`/collections/servicing`) via Open contract, Retail handoff, Daily close, Accounting, Parallel-run readiness, Work ownership, Portal setup and Provider outbox. Source evidence is under Reconciliation. Owner walkthrough is pending; do not use the routes for real transactions before the new migration and database tests are verified.

Verification: prior focused collection suite 266/266 passed. Final combined focused unit suite passed 298/298 tests (40 files); focused changed-file ESLint checks and independent cross-reviews cover each workflow. Final schema-dependent type checking and isolated database tests are not confirmed. The security review blocked Prisma regeneration due to an unverified external Application Insights telemetry connection despite telemetry-disabling flags. Do not bypass this restriction. New generated model and second migration, full combined database integration, final type checking and authenticated browser walkthrough remain unverified. The first effective-schedule migration was applied successfully in a synthetic-only database during the preceding stage. No operational database writes, provider calls, commit, push or deployment. Private review queue is outside the writable workspace; this repository register records the review state: Needs verification.

## December 20 - Standalone operational controls and integration rehearsal

Continuation of committed baseline `90064f46` on `codex/general-next-refinement`. DealerCenter continues as the authoritative financial source during the parallel run; independent records are shadow records, not a second official balance. This continuation adds operational tools, not authority to send messages, charge a customer, issue an official financial document, post to the GL, or perform cutover.

Review the compact worksheets under `/collections/servicing`: Portfolio, Standalone contracts, Imported daily close, Standalone daily close, Shadow posting periods, Accounting, and Parallel-run readiness. Customer access readiness and provider test outbox remain separate manager tools.

The cutover register now requires a distinct review of standalone portfolio coverage, overlap resolution, standalone payment evidence and shadow posting period controls. The policy revision has advanced so evidence recorded under the previous control set is explicitly stale until reviewed again. This is intentional conservative evidence handling, not a financial cutover authorization.

| Remaining gap | Implemented | Release / verification boundary |
| --- | --- | --- |
| Portfolio coverage | Manager workbook with latest committed imported snapshots, stale or missing reports, open unattached standalone shadow contracts, separate totals, search and possible-overlap exceptions. Read under one repeatable-read snapshot. | No combined authoritative receivables total or automatic merge. Validate migrated data and scaling. |
| Standalone financial documents | Internal monthly statement, remaining-balance review, exact payment/return evidence PDFs and attributable, source-bound generation audit. | No official payoff, payment receipt, title release or customer delivery. |
| Standalone daily close | Tender classification, independently observed payment/return evidence, discrepancy review and current fingerprint, append-only history and audited unmapped CSV. | Does not receive money or settle accounts. Attached history is excluded; fail closed on unsupported size or invalid evidence. |
| Shadow posting periods | Manager date cutoff with evidence/reason and controlled reopening; coordinated serialization on contract, entry, schedule, migration and relevant settings changes. | Applies to shadow posting only; ordinary DealerCenter imports continue. Does not certify financial close. |
| Customer portal | Synthetic invitation/challenge, scoped grant/session, expiry, replay, attempts, revocation and audit rehearsal. | Public portal remains disabled; transactional production credentials, verified contact delivery and security acceptance are outstanding. |
| Payment-provider foundation | Manager-only simulated capture, settlement, return and decline callback history, exact synthetic identity/amount/currency and duplicate prevention. | No real provider connection, money movement, settlement matching or posting. Real provider contracts and secure callback routing require acceptance. |

Verification: final combined focused unit suite 333/333 passed (46 files); changed-file ESLint passed (51 files), independent cross-reviews performed and scoped diff check passed. Added database integration coverage for period control, portfolio, document generation and portal rehearsal; not executed against a database. Full TypeScript verification was also blocked by the environment's security review of an external Application Insights telemetry connection. No safe regeneration/typecheck completion or authenticated browser verification claimed. No commit, push or deployment requested for this continuation; preserve unrelated local changes. Review state: Needs verification.

Acceptance boundary: verify the generated Prisma client and additive migration, all new database paths and concurrency controls against an isolated database, and the authenticated staff walkthrough before deploying. The prior generation security denial remains unresolved; no bypass or production database test writes. Live vendor contracts, credential management and verified tenant-specific routing, customer identity proof/delivery, legal and accounting approval of official documents, real settlement and payment posting, complete two-month parallel-run evidence, and explicit financial cutover/rollback approval remain separate release requirements.
