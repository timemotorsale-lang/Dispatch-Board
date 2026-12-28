# TMS Recon enterprise refinement — implementation and review record

Branch: `codex/vehicle-recon-refinement`. Approved standard: TMS Recon Enterprise Workflow & Navigation Implementation Standard v1.0 (December 27, 2026). This record supplements, not replaces, that standard.

## Consolidated review

All four implementation slices are in one working tree, awaiting owner review. No new commit, push, merge or production deployment is authorized by this record. No schema migration or production-data rewrite was introduced.

| Approved section | Implementation / review evidence |
| --- | --- |
| 1. Enterprise benchmarking | Work-queue and dispatch patterns applied with original TMS styling; no product interface copied. |
| 2. Landing-page audit | Reduced toolbar and visible operational scope; search, filters and saved views consolidated. |
| 3. Command Center | Eight actionable metrics, explicit list/board, stage shortcuts, focused results. |
| 4. Four workspaces | Work Queues, Shop Dispatch, Outside Vendors, Performance, share existing read scope. |
| 5. Toolbar | New repair order, Refresh and secondary tools under More. |
| 6. Best Next Action | Canonical repair-stage, parts and job links; resolver and reason; existing guarded transitions retained. |
| 7. Needs Attention | Nine overlapping exception groups with distinct overall RO count, before pagination. |
| 8. Vehicle list | Compact expandable rows, identification, custody location vs planned vendor, stage age and action; focused search and work queue. |
| 9. Role defaults | Effective-role navigation preferences, explicit URL overrides; no authorization changes beyond route allowlist. |
| 10. Metric clarity | Separate stage/promise overdue, scoped totals and explicit incomplete evidence. |
| 11. Performance | Inventory and customer turnaround, verified frontline, bottlenecks, throughput, cost and wait/work evidence, drilldowns, bounded authorized cohorts. |
| 12. Acceptance standards | Targeted tests, typecheck and authenticated local HTTP verification; remaining gates below. |

## Verification

- 84 tests passed across seven focused unit test files; focused ESLint passed.
- TypeScript check over changed Recon entry points, their imported dependencies and focused tests passed. Full-project typecheck ran out of memory at the default Node heap.
- Authenticated requests returned HTTP 200 with updated page markers from localhost:3000 for Work Queues, Shop Dispatch, Outside Vendors, and Performance. Development fixture database isolated from production.
- Existing browser regression specifications updated for intentional navigation changes. Full browser suite and end-to-end visual review not completed; actual browser interaction, mobile layout, first-row placement, and two-click acceptance must still be checked.
- Full CI and production smoke test not run; no claim of readiness for deployment.

## Pending acceptance / decisions

- Owner walkthrough and approval of the entire four-phase implementation before one consolidated commit.
- Validate every queue link and count including multiple pages, representative staff roles, keyboard/mobile and return behavior, complete vendor lifecycle, authorization, QC and legacy workflows in browser tests.
- The quick detail is an inline expandable surface; customizable column/pin preferences and measured improvements are not claimed.
- No new at-risk/stalled business thresholds, business-hour calendar, retention rule, financial denominator or unverified historical evidence backfill has been invented. Confirm the open policy decisions in the approved standard before expanding those features.
- Do not enable external communications or bypass existing repair, financial, QC, permission or deployment controls.

## Follow-up: column preferences, identity and operational aging (December 27, 2026)

Approved by owner: default stalled threshold of one business day, configurable per store; internal stage aging in business hours; total vehicle turnaround in calendar time. The earlier `c3af8e0` consolidated implementation is the baseline for this follow-up.

- **List preferences:** hide/show, reorder and reset optional columns; persist the ordered column keys in this browser per signed-in account and organization. Vehicle identity and the next action are fixed. Available additional columns: total calendar order age, last verified progress and blockers. No customer data is persisted in preferences.
- **Vehicle identification:** show recorded color and authorized VIN (otherwise VIN suffix), and recorded customer name for customer repairs only, within existing authorized Recon views. Explicit unknowns remain unknown; TV mode excludes names and full VIN. No production identity records are populated or modified.
- **Operational clock:** default 540 staffed minutes for the current 9-hour Mon-Fri schedule; use each store's configured business windows and holidays. Management may adjust or disable the stall threshold and select the internal display clock. Verified current-stage entry/published progress resets the advisory clock; draft saves do not. At-risk starts at a configurable 80% of a valid stage target, before its actual deadline. Neither advisory changes repair authorization, targets, custody, approval or QC gates.
- **Reporting:** separate current-stage business/calendar metrics, stall and at-risk work queues, and calendar elapsed total turnaround. Historical reporting retains elapsed time; no current calendar is applied retroactively to past stages. Customer promises keep their actual deadlines. Insufficient history is not synthesized.
- **Review evidence:** 130 focused unit tests passed; focused lint and scoped application TypeScript check passed; broad test-inclusive TypeScript check reported fixture typing errors outside the normal application configuration; local authenticated HTTP 200 for list, stalled and at-risk, settings, dispatch, vendors and performance. Native browser verified hiding a column, persistence across refresh, moving a column, scrolling the menu and restoring defaults. Development fixture data only. Independent reviewers checked privacy, permission boundaries and clock edge cases. Full CI, live production and full browser suite remain unverified. No commit, push, merge or deployment in this follow-up pending owner walkthrough.

## Follow-up: Customer Shop, vendor workbench, column menu and Shop Dispatch (December 27, 2026)

Baseline: b58dc45 on codex/vehicle-recon-refinement. One candidate working-tree refinement, pending owner review.

- Customer Shop is a dedicated navigation entry and a server-enforced customer-repair-order scope. Search, stage/status queues, pagination, saved views and counts stay within that scope even if an inventory filter is supplied. Existing customer intake defaults to walk-in; the governed intake can still intentionally change the relationship. Existing inspection, diagnosis, estimate and repair workbench actions reuse the same repair order, not separate records. Claims/warranty recovery, labor guide, diagnostics and comebacks are clearly labeled shared authorized service tools; no new warranty adjudication system or customer-facing portal is claimed.
- Outside Vendors opens selected work directly with compact identity, actual custody, next action, target/follow-up, approval and parts evidence, a five-step progress strip and existing guarded controls. Scheduled transport is not actual arrival; repair authorization, return and QC remain separate evidence.
- Columns opens an anchored native popover without moving the list or navigating; can show/hide, reorder, reset, close with Escape/outside click or Done. Existing user-scoped browser preferences and fixed identity/next-action columns remain.
- Shop Dispatch is the internal execution queue for authorized repair jobs (ready, assigned/active, waiting/blocked, QC). Filters and job rows precede optional staffing/dispatcher detail; locations without active work/staffing are nested. Capacity remains unknown when not verified; no invented assignments or staffing assumptions.
- Enterprise research: public AutoLeap work-order/technician assignment documentation, Shopmonkey estimate authorization documentation, Tekmetric Sublet and Technician Board documentation. Borrowed workflow principles only, retaining original TMS visual identity and governed records.
- Review evidence: authenticated localhost returns HTTP 200 for primary routes; native Edge confirmed Customer Shop with customer-only counts, an in-place Columns overlay and Escape dismissal, Dispatch queue with collapsed staffing, and the selected vendor workbench with actual receipt not recorded and progress steps. Local data only; Dispatch fixture had no matching jobs so no job execution was attempted. 67 focused unit tests passed on the final candidate; scoped application typecheck passed; focused lint had zero errors and one existing intake hook-dependency warning. Independent review was performed. Full CI, automated browser regression and production deployment are not claimed.

No schema changes, production data mutation, permission expansion, external messages, push, merge or deployment.

## Follow-up: Authorization desk, warranty/comebacks and customer intake (December 27, 2026)

Baseline: 27c47f9 on `codex/vehicle-recon-refinement`; one working-tree candidate pending owner review.

- **Authorizations:** one compact searchable queue for diagnostic/inspection consent, customer and inventory estimates, outside vendor approvals/supplements, parts purchasing and recorded decisions on open orders. Each action opens the original governed approval record; no alternative approval engine, new permissions or automatic authorization. Insurance and warranty claims remain in the existing claims desk. Closed order history remains on the original RO.
- **Warranty & comebacks:** compact search and case register, released/QC-passed original job required, preserved original repair and cost records, explicit same-vehicle/customer/origin corrective RO link, and versioned audit history. A follow-up may use an existing active RO or start a new visit after closure; claim coverage and liability are decisions, not inferred. Identity and financial fields are subject to existing capability policy. Constrained grants fail closed where the aggregate projection cannot enforce row/field restrictions.
- **Customer intake:** Find/add uses the typed search query; existing matches can resume a matching active RO or start a new visit for a closed RO without re-keying customer or vehicle. Owner-approved rule: one active RO per vehicle; record additional reported concerns as advisor-review intake notes, preserving original complaint, authorization, repair scope and custody. New scope requires its existing governed estimate and authorization. Exact customer, vehicle, location and version checks protect existing-order updates; duplicate retries use a stable command key. Unknown identities use the existing canonical customer/vehicle creation path.
- **Navigation:** user-facing product name is TMS Shop & Recon; URLs and existing rollout flags retained.
- **Benchmark:** Shopmonkey's per-service approval and consent methods; Tekmetric's approval/decline audit and vehicle job history. Borrowed workflow principles, not proprietary user interfaces.
- **Review:** 90 focused unit tests across 10 suites passed, scoped application/type test check and focused lint passed on the final candidate; browser confirmed authenticated Authorizations, Customer Shop, Warranty & Comebacks, and Find/add navigation to the intake form on localhost:3000. The local fixture had no eligible released/QC-passed original job to exercise a full comeback case in the browser. Full browser mutation regression and full CI are not claimed. Independent review addressed constrained access, identity, scope and retry safety. No schema migration, live data modification, external communication, commit, push, merge or deployment.

## Next approved implementation standard

The owner-approved next refinement is governed by [TMS Shop & Recon — Enterprise Operational Excellence Implementation V2.0](ENTERPRISE-OPERATIONAL-EXCELLENCE-IMPLEMENTATION-V2.0.md). Implementation is in progress; the specification remains the approval baseline. The following evidence records the working-tree candidate, not final acceptance.

## V2.0 implementation checkpoint (December 27, 2026)

Branch `codex/vehicle-recon-refinement`, baseline `a766027`. Owner amendment: retain the original RO Workbench and Parts Workflow; add optional RO Overview and Parts Overview links in Tools. No commit, merge, production deployment, schema migration or external communication. The original canonical workflows remain the execution surface.

| ID / phase | Implemented in this candidate | Outstanding acceptance / implementation |
|---|---|---|
| V2-01 / 1 | Standalone compact RO Overview; precise RO context and return links; VIN, color and customer; current action and canonical tools. | Full mobile, keyboard and navigation walkthrough. |
| V2-02 / 1 | Original concern plus audited additional intake concerns, actor and timestamp, explicit unlinked disposition; link to existing add-concern intake. | Per-concern disposition and durable estimate/job links. |
| V2-03 / 2 | RO Parts Overview for recorded demand, readiness, POs, supplier commitments, receipt, discrepancy, custody, returns and recovery; canonical parts actions and scoped global Parts Operations shortcut. | Comprehensive organization-wide lifecycle queue, pagination and financial reconciliation. |
| V2-04 / 2 | Compact assigned-job workstation, current before next, scoped labor clock and recorded parts readiness, canonical job actions. | Stateful lifecycle browser tests and complete technician workflow validation. |
| V2-05 / 2 | Contextual service appointment planning link to existing calendar. | Persisted appointment-to-intake/RO transfer and end-to-end validation. |
| V2-06 / 2 | Latest recorded inspection and findings with link to canonical estimate. | Deduplicated finding-to-estimate line transfer and acceptance tests. |
| V2-07 / 3 | Closed-RO decision history lookup with exact identity, location and capability checks; current authorization remains governed. | Comprehensive historic procurement/vendor decision events and browser acceptance. |
| V2-08 / 3 | Contextual vendor work and dependencies through original vendor tools. | Complete internal vendor delivery, invoice and lifecycle integration. External portal remains conditional. |
| V2-09 / 1 | Database-paged 20-row same-vehicle/customer/work-type service history with authorized location scope. | Deferred recommendation transfer with original provenance. |
| V2-10 / 3 | Contextual advisor notes, customer promise, billing and handoff links to canonical records. | Dedicated communication and delivery lifecycle, follow-up acceptance. |
| V2-11 / 4 | Any/full/partial estimate conversion for customer and inventory cohorts, explicit denominators and prior-period comparisons. | Reconciled revenue, GP, average RO and full reporting acceptance. |
| V2-12 / 1+4 | Exact identity and constrained-grant boundaries, paged service history, contextual returns. | Broad directory scaling, cross-device preferences, full accessibility, browser and performance regression. |

Verification: 110 focused unit tests across 10 suites passed. Authenticated HTTP checks on isolated local fixture returned original RO Workbench and both new tools for manager; sales received unavailable responses, technician could open RO Overview but not Parts Overview. Browser launch was blocked by local browser sandbox, so visual interactive/mobile acceptance is not claimed. Independent reviewers identified and corrected scope and identity leaks, with original workbench preserved. Full CI and V2 acceptance have not been completed. The candidate is intentionally uncommitted pending owner review and completion of remaining scope.
## Remaining-refinements checkpoint — December 27, 2026

Branch `codex/vehicle-recon-refinement`, base `8657bb4`. Owner review required before commit. Original RO Workbench and Parts Operations remain intact. No schema migration, production deployment, production data changes, or external notifications. The local review uses synthetic fixtures only.

| Approved remaining item | Candidate outcome and acceptance boundary |
|---|---|
| Individual concern tracking (V2-02) | RO Overview register preserves original intake, audited additional concerns, separate new concerns, accountable owner, review date, exact diagnosis/estimate line evidence and resolution/QC state. Superseded historical evidence is not silently discarded. Updates use scoped audited commands, expected versions and idempotency. |
| Inspection-to-estimate (V2-06) | Recorded failed/advisory findings transfer deliberately into the canonical estimate draft with stable inspection provenance; already represented findings are excluded, including across revisions. Staff sets scope/pricing or explicitly records zero charge; transfer never grants repair permission. |
| Appointment-to-RO continuity (V2-05) | Customer service appointment retains exact customer/vehicle/location and concern through governed intake; actual arrival remains explicit. Existing active RO is reused and secondary appointment provenance retained; one-active-RO safeguard remains. |
| Deferred recommendations (V2-09) | Select exact prior declined/deferred estimate line under prior authorization, same vehicle/customer and scoped history; create a separate current concern with immutable original references. No silent authorization, duplicate transfer or original-RO rewrite. |
| Vendor lifecycle (V2-08) | Actual vendor parts delivery uses receipt-line identity, exact vendor work and custody, quantity, receiver and evidence, stock issue and idempotency; partial/missing delivery blocks release. Existing scoped accounting invoice records are linked/read through; posting stays governed. Historical free-text shipments require explicit reconciliation to avoid duplicate stock issues. Direct supplier-to-vendor receiving without dealership receipt remains unavailable. Staff attestation is required to reconcile approved free-text list with structured demand. |
| Financial metrics (V2-11) | Closed customer RO closure-period cohort: reconciled settled net invoice value (excludes tax), average verified RO value, reviewed actual direct cost and gross profit as direct contribution. Explicit evidence coverage and denominators; missing, stale or inconsistent evidence excluded, losses included. Not accounting gross profit or cash receipts; no estimated labor or unreviewed costs. |
| Browser/accessibility/performance (V2-12) | Authenticated Chromium local review of command center, performance, RO Overview, Parts Overview, outside vendors and dispatch; desktop and 390px mobile; keyboard focus, contrast fixes and responsive tables with preserved semantic headings. See verification below; full end-to-end role/transaction and production performance acceptance remains open. |

Benchmark references (patterns, not interface copies): [Tekmetric End of Day Report](https://support.tekmetric.com/hc/en-us/articles/4421136234775-End-of-Day-Report), [Tekmetric Profit Details Report](https://support.tekmetric.com/hc/en-us/articles/34901435075863-Profit-Details-Report). The candidate uses the existing reviewed actual-cost ledger and a closed-RO/settled-invoice reporting cohort rather than assuming that all invoiced or estimated orders are equivalent.

Combined verification: 512 tests passed, 10 skipped (53 files passed, 5 skipped); changed-source scoped TypeScript and ESLint passed; whitespace check passed. Focused runs also covered appointment/inspection, vendor release/delivery/invoice scope, and finance evidence. Full CI, multi-browser/manual screen-reader validation and production-scale load tests are not claimed. Browser timings are warm development navigation observations, not a production SLA.

Final browser smoke on local port 3000: all six authenticated routes returned HTTP 200; axe WCAG 2 A/AA and 2.1 AA returned zero automated violations at desktop on those routes, and 390px viewport had no document horizontal overflow. Three additional dark/mobile scans (work queue, financial performance, Parts Overview) returned zero automated violations. Columns popover opened via Enter and closed via Escape. The final observed navigation times were 0.44–6.54s (vendor/dispatch slower during local development recompiles); controlled load/production benchmark intentionally remains open. Automated accessibility checks are not a substitute for complete manual assistive-technology testing.

Concern persistence integration: isolated synthetic RO M2-dcb27527-FILL-2 successfully added/read a concern, replayed a duplicate idempotent request, rejected stale register version, and updated/reloaded the record while preserving original intake concern and canonical RO version. Deferred recommendation transfer was covered by focused unit tests, not a historical fixture browser transaction.

Additional Chromium navigation: Customer Shop and Authorizations returned 200; the vendor queue opened the selected Diego Body Shop work detail, displayed the scheduled/unconfirmed custody state and explicitly flagged ambiguous vendor billing identity instead of attaching an unverified invoice. Vendor detail automated axe scan reported zero violations. RO Overview concern disclosure opened interactively. This verifies navigation and visibility, not a full appointment, inspection, vendor-delivery or historical-transfer browser write lifecycle.
