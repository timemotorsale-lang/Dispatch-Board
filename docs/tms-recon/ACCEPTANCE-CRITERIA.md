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
