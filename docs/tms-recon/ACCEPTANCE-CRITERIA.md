# TMS Recon acceptance criteria

All requirements are planned, not verified. Trace tests and evidence to these IDs in [VERIFICATION-REPORT.md](VERIFICATION-REPORT.md).

| ID | Gate | Required evidence |
|---|---|---|
| AC01 | Canonical projection | 7 columns, 4 lanes, one eligible card per RO, all scoped totals, legacy derived stages, reopened/recent closed orders, distinct multiple ROs per vehicle; GET no mutation |
| AC02 | Interoperability | Create via either workspace, edit in either, preserve estimates, parts, assignments, work state, completion, reopen, history; no duplicate records |
| AC03 | Authorization | Existing server policies, role/store isolation, redaction, direct endpoint flag enforcement, invalid move refusal with exact blocker and unchanged position, stale/concurrent updates |
| AC04 | Parallel operations | Classification, open/required/not required/waived/skipped/reopened milestones, one card, correct primary projection, QC guidance only in Recon; Classic behavior unchanged |
| AC05 | Operational rules | R1–R12 coverage: uncertainty/safety, blockers, clocks, holidays/DST, overlapping intervals, stale cache, priority starvation and safety, actual capacity, approvals, QC, metrics, notification and dispatcher/shop focus |
| AC06 | Parts | Needed Parts -> Parts Search Workbook -> Buy & Receive -> Use & Return using same records; reservations/receipts not double-counted |
| AC07 | Completion | Technician completion, release readiness, shop exit, customer handover and frontline readiness distinct; no unsupported completions |
| AC08 | Analytics | Verified history and denominators; no invented labor/time/cost; missing acquisition not substituted; all drilldowns reconcile; stage and elapsed times distinct |
| AC09 | Communications | Independent workspace/in-app/SMS/email controls, OFF/DRY_RUN/LIVE simulated, consent/frequency/business hours, current state, secure link, callback authenticity/idempotency, uncertain retry, opt-out, ambiguity, module/sender isolation |
| AC10 | UX | Board-first compact 7 columns, legible cards/four lanes, search/filter/list/mobile queue, contextual return, accessible drag alternative, focus/touch/zoom, TV redaction, no decorative or duplicate forms |
| AC11 | Performance | At least 200 seeded ROs; documented environment, initial board load target ~2 seconds, report measured latency and scope; page counts, indexes, no per-row queries, concurrency/refresh |
| AC12 | Release | Additive migration on isolated data and rollback/backup plan; Classic regression, independent review, all required checks; exact revision and health before separately authorized production release |

## End-to-end scenario suite (isolated synthetic data)

- A Rapid: intake, diagnosis, classification, approval, sourcing/receiving/using parts, repair, detail, QC, shop handoff, existing frontline readiness.
- B Complex: partial approval, scope/revision, parts delay, sublet, parallel cosmetic, QC failure/rework, successful completion.
- C Customer: preliminary estimate, authorization, parts, technician assignment, repair, QC, billing, ready for pickup, actual handover.
- D Interchangeable: create in Classic and in Recon; continue from either; verify estimate revisions, parts, staff, completion and reopening reflected with no duplicate orders, expenses or alerts.
- E Communications: provider simulation and all communication modes; preferences, business hours, estimate links, duplicate events, signed callbacks, retry, STOP/START/HELP, unmatched inbound, Collections isolation, switches independent. No unauthorized external delivery.
- F Exceptions: missing and legacy data, several ROs per vehicle, concurrent changes and stale clients, duplicate submissions, denied transitions/authorizations, insufficient parts, revisions after work begins, reopened orders, incomplete QC, switch off/on, role/store isolation, integration outage.

## Required checks

Relevant lint, typecheck, build, unit, integration and Playwright tests at checkpoints; baseline and full regression before release. Existing tests must protect original Classic behavior. Authenticated desktop and phone review as GM, Service Department Manager, Advisor, Mechanic, Parts, QC, Lot/Detail. Record exact commands, environment, synthetic fixtures, observed results, errors and artifacts. Independent implementation review is mandatory. A required failed or unexecuted check is not a pass.

## Current checkpoint evidence (cafc92b2, 2026-12-26)

| Gate | Local evidence at checkpoint | Remaining release evidence |
|---|---|---|
| AC01 | Board and TV projection, multiple/reopened/recent orders, scoped counts, read-only regression | Exact release-revision CI |
| AC02 | Connected customer, Rapid and Full inventory workflows and separate reopen test | Combined partial approval/revised active work and governed sublet service test passed; separate rework browser passed; exact combined browser remains |
| AC03 | Six-role fresh browser matrix, Lot/Detail duty, scoped DENY, stale and missing evidence guards | Exact release-revision CI and final independent review |
| AC04 | Parallel detail/cosmetic evidence, classification, QC acknowledgment, separate Classic skip/waiver tests | Complex partial/revised approval and sublet service plus separate Full rework browser passed; exact combined browser remains |
| AC05 | Evidence-bound current/history blocker clocks, staffing/dispatch, priority, business hours and alert grouping | Connected Full failed QC/rework passed; final independent review |
| AC06 | Compact parts full separate browser regression, reserve/issue/install connected journeys | Connected complex sourcing/receiving/returns with revisions remains; separate full parts browser previously passed |
| AC07 | Technician, final QC, internal-cost release, actual shop handoff and customer handover | Actual separate frontline transition passed in extended Rapid browser journey; exact release CI |
| AC08 | Populated individual/team analytics and drilldowns, verified intake/current promise revision, original preserved | Exact revision regression plus broader populated history checks |
| AC09 | Independent controls, simulated send, portal request evidence, signed SMS/email status and STOP; durable summary simulation | Durable injected non-approval simulation also passed; real provider publisher and approval link handling, live staff delivery, reviewed ingress remain separately gated |
| AC10 | Desktop/mobile/TV, board/list filters, keyboard move alternative, contextual return, role matrix | Final release visual review |
| AC11 | 443 synthetic ROs, warm authenticated dev median 1877 ms (not production SLA) | Exact production-mode benchmark and realistic concurrency |
| AC12 | Step 0, previous full local regression/build, additive migrations on disposable schemas, local checkpoints | Final local Webpack build passed; corrected-temp regression green with final additions separately verified. Exact clean CI and recovery drill; separately authorized release |

Do not treat local evidence as a release approval. See STATUS.md and VERIFICATION-REPORT.md for exact results, dates and caveats.


### Colored card and movement acceptance (2026-12-26)
- AC01/03/10: verify semantic tone and label combinations including critical and aging precedence, true desktop drag with one exact eligible stage, invalid drop and canonical refusal, keyboard/mobile alternative, refresh persistence and deduplicated event. Verify light and dark computed color and four appearance/viewport captures; see exact result in VERIFICATION-REPORT.md.
- AC02/04/06/08/09/11/12 are not automatically closed by this slice. See FINAL-ACCEPTANCE-AUDIT.md for outstanding acceptance requirements, independently gated integrations and no-production boundary.

### Updated local acceptance evidence (2026-12-26, 51853370 working tree)
- AC02/03/06/07/10: exact Flag and Photo UI, assignment/evidence permissions, persistence and connected customer closure passed. Physical camera and final release visual acceptance remain.
- AC04/06: combined single-RO complex exception journey passed ten Chromium/HTTP checkpoints and shared canonical service integration; additional authorized jobs remain open. No claim of all-click full close.
- AC09: 39 focused isolated provider/policy/approval-link/callback tests passed. Live publisher, real staff delivery, reviewed ingress and credential/canary approval remain gated.
- AC12: local synthetic backup/restore verified exact critical-record fingerprints, 421 tables and 236 completed migrations. Not a production recovery drill. Linux storage checks and exact release CI required.
- AC11: production-mode local warm board load benchmark 1055 synthetic ROs, 18/18 across six independent same-role authenticated sessions, median 1036.5ms, p95/max 1136ms (target ~2000ms); canonical counts unchanged. Cold-start/production hosting and exact released revision remain unverified.
- AC12: exact source full regression 8339 passed/306 skipped, lint passed, Webpack build passed including TypeScript and 553 static pages. Do not substitute Windows local verification for native Linux CI or owner release approval.

### Latest AC08/09/12 evidence (2026-12-26)
- AC08 broader populated history and prior/current denominator verified by isolated Chromium; explicit caps remain fail closed.
- AC09 actual orchestration with injected transports now implemented and focused tests pass. Public ingress, real provider/recipient authorization and verified receipts, staff SMS enrollment/provider, configurable templates and production operations remain open.
- AC12 native Linux matrix defined; must run and pass on exact candidate. CI-only authorization does not authorize merge, deployment or operational release.
