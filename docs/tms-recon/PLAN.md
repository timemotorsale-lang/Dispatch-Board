# TMS Recon implementation plan

Baseline: [MASTER-SPECIFICATION.md](MASTER-SPECIFICATION.md) v1.0. This is the initial sequencing plan; Step 0 must fill in actual technical findings before code changes. No application implementation has begun.

## Step 0 — Audit and baseline

The target branch was created from GitHub main at 892aca980ce697679040b8a961fa3094832b7c4f. Verify the actual branch HEAD, working tree, current deployment revision and CI before implementation. Preserve unrelated work.

Verify historical audit (2026-12-04, codex/enterprise-general-refinement, 053cb572), not assumed current:

| Area | Candidate evidence / location | Current evidence |
|---|---|---|
| Stack and tests | Next.js 16, React 19, TypeScript, Prisma/PostgreSQL 17, Vitest, Playwright, Ubuntu Docker | Pending |
| Repair stage authority | src/server/shop-recon/{foundation,workflow,policy,service,repository,projection}.ts; /api/shop-recon/[repairOrderId]/transition | Pending |
| Vehicle and inventory linkage | RepairOrder.origin, ShopReconLifecycle, InventoryUnit, InventoryAcquisitionCase, InventoryTitleReadiness | Pending |
| Estimate and consent | RepairEstimateVersion, RepairAuthorization, CustomerEstimateApprovalRequest, /portal/estimate/[token] | Pending |
| Parts and vendor | RepairPartDemand, reservations/receipts/readiness, RepairVendorWork, ShopReconParallelOperation | Pending |
| QC and evidence | RepairQualityInspection, VehicleEvidenceObject/Link, src/lib/vehicle-photo-coverage.ts | Pending |
| History | ShopReconLifecycleEvent, RepairOrderStateEvent, InventoryUnitStateEvent, enterprise audit | Pending |
| Time/refresh | src/server/customers/sla/customer-sla-clock.ts, src/hooks/use-live-refresh.ts | Pending |
| Access | src/server/policies/access.ts, shop policy, VehicleOperationsFeatureFlag, store scoping | Pending |
| Messaging/scheduler | Collections Twilio adapter, Resend, CustomerCommunicationPreference, deploy/docker/scripts/run-production-scheduler.mjs | Pending |
| Existing defects | Advisor limited to 12 records, text-inferred lanes, persisted/derived stages, minute-loop clocks, closed data omission | Pending |

Deliver actual capability matrix (existing/partial/disconnected/missing), stage mapping and tests, scoped query design, permission matrix, model/milestone choice, migration/rollback and event design, provider routing/exposure plan, test baseline, governing skills and benchmark findings. Confirm historical claims before relying on them. Record discrepancies in DECISION-LOG.md and stop for material conflicts. Use existing project docs and verified file paths.

## Milestones

| ID | Scope | Completion gate |
|---|---|---|
| M1 | Independent Board shell, 7-column projection, 4 lanes, counts, existing blockers/clocks, visual states, TV, flags | Read-only projection correctness; permissions; no writes; existing data only (unknown classifications explicit) |
| M2 | Cards, canonical quick actions and drag alternatives, My Work, search, filters/list, return context | Complete eligible dataset; valid/refused transitions; cross-workspace writes and navigation; mobile accessibility |
| M3 | Additive track/milestones/settings; R1–R5/R7/R11/R12; typed audit history | Isolated migration and compatibility; classification, aging, parallel milestones, advisory workflow and settings tests |
| M4 | Approvals, R6/R8/R10, SMS/email, unmatched messages, independent controls, exposure plan | Partial approvals, durable dedup, provider simulation, consent, routing, no real sends, Collections isolation |
| M5 | R9 performance, clickable aging/cost-independent operational analytics and historical baseline | Reconciled verified metrics, missing data handling, drilldowns, performance definitions |
| M6 | Hardening, security, realistic data performance, complete validation and report | All acceptance gates, role/desktop/mobile review, Classic unchanged, deployment and rollback plan |

Run in order continuously once implementation is authorized, with small verified slices and checkpoint commits; no automatic push/merge/deploy. Record commands, exact results, commit, defects and remaining work in STATUS/CHANGELOG/VERIFICATION-REPORT. Stop conditions in the master govern. Do not mark dependent work complete when a critical gate is not verified.

## Release boundary

After prototype verification, obtain production authorization; review required CI for exact revision, merge through normal process, backup and migration recovery, deploy and independently verify health/revision and Classic. First authorized activation available to all eligible staff; verified SMS/email may be independently enabled at that release. Any future retirement requires separate decision. No activation is authorized by this plan.

## Step 0 findings — 2026-12-26

- Original checkout `codex/general-next-refinement` is dirty and untouched. Fresh independent clone: `C:\workspace\dispatch-tms-recon`; feature branch `feature/tms-recon-board` from the approved documentation head `675a4c934e31aa08a1c067ad6b459435d3b6f6ac` on `codex/vehicle-repair-refinement` (base main `892aca98`). No push, merge, deployment or live configuration changes authorized.
- Governing skills: benchmark-enterprise-workflows, build-and-verify-a-change, build-from-outcome, debug-and-verify-workflow, design-a-reliable-workflow, simplify-an-operations-workflow all located and read. Also apply repository AGENTS.md and Enterprise Refinement Standard. Independent architecture review performed; application review still required.
- Stack confirmed: Next 16.4.6 / React 19.2.7 / Prisma 6.19.3 / Vitest 4.1.12 / Playwright 1.51.1 declarations, Node 24.16.0 locally; CI PostgreSQL 17, local fixture PostgreSQL 18. `npm ci --offline` failed Windows symlink permission; `npm ci --offline --install-links` failed missing cached dependency. `npm ci --install-links --prefer-offline --no-audit --no-fund --fetch-retries=0 --fetch-timeout=15000` passed, installed 518 packages; lock unchanged. No validation disabled.

| Audit item | Finding / intended implementation |
|---|---|
| Lifecycle | `foundation.ts` confirms all 16 canonical stages, `workflow.ts` defines governed transitions and legacy derivation. Existing POST `/api/shop-recon/[repairOrderId]/transition` delegates to canonical service with expected revision/idempotency and permission checks. No new stage writes. Mapping tests cover all 16 exactly once, and release readiness versus actual exit. |
| Read scope | `repair-order/read-access.ts` provides `assertRepairReadEntry` and `readableRepairLocations`. Existing Shop overview is organization-wide/open-only and overly broad for direct reuse. Separate read-only repository must apply organization/location scope on every query before projection. Query minimal fields, paginate, calculate full scoped counts; no per-card workspace lookup. |
| Existing projection | `shop-recon/projection.ts` only surfaces first blocker and may sum multiple approved estimates. New board projection will present all verified applicable blockers and use current revision/authorized amount only when permitted. Preserve Classic behavior. Advisor action queue truncates to 12; do not use it. |
| Historical cards | A derived shop-exit stage may originate from release authorization alone, not actual handover. Treat readiness, confirmed shop exit, customer handover and inventory frontline as distinct. Seven-day Done window requires verified closure/exit, not arbitrary update time. |
| Data | Schema confirms RepairOrder, ShopReconLifecycle, RepairEstimateVersion, RepairAuthorization, CustomerEstimateApprovalRequest, RepairPartDemand, RepairVendorWork, RepairQualityInspection, VehicleEvidenceObject/Link, InventoryTitleReadiness, InventoryAcquisitionCase, UserDuty, CustomerCommunicationPreference, VehicleOperationsFeatureFlag. |
| Milestones | Existing ShopReconParallelOperation is title-specific; separate additive `COSMETIC`/`DETAIL` milestone model in M3 with lifecycle relation and scope. Do not change title semantics. Existing lifecycle event JSON payload can carry source; preserve canonical audit/version checks. Migration only on isolated synthetic fixture; no destructive DDL. |
| Clock | Foundation uses America/Chicago weekday 09:00–18:00 and minute iteration; board needs efficient day-window overlap, explicit unknowns, holiday/pause handling; test DST and closed days. Existing customer SLA clock present. |
| Refresh | `use-live-refresh.ts` only focus/visibility, not periodic. Add board-specific visible-only 15-second polling, no global behavior changes. |
| Feature and permissions | Existing fixed vehicle feature catalog has no TMS_RECON code. Independent default-off environment control for M1, existing server permission helpers; server-derived nav visibility, never expose unauthorized data. Off disables only new routes/jobs. Separate billing/financial access and TV vehicle-only projection. |
| Communications | M4 must verify existing Twilio/Resend, consent, scheduler and signed inbound; no actual sends or external exposure. Collections settings must be untouched. |

### Benchmark and UX decisions
No `docs/benchmark/BENCHMARK.md` in branch. Official vendor public capability references (not proprietary content/design): CCC repair workflow (https://www.cccis.com/collision-repairers/shop-management/vehicle-workflow) connects production boards to estimate/shop records; Tekmetric service writer workflow (https://support.tekmetric.com/hc/en-us/articles/360043239813-Repair-Order-Workflow-Overview-for-Service-Writers) connects inspection, approval, and parts for authorized work. Adopt shared canonical records, fast entry to existing actions and a compact exception-driven board rather than implementing duplicate forms or copying either interface.

### Proposed M1 files and risk controls
- New route under authenticated app group `/recon-board`, new server-only read service and pure board projection, dedicated feature toggle and navigation link through existing app shell. Existing screens and transition contracts unchanged.
- Read-only board: map canonical stage to seven display columns, four lanes, unknown tracks explicitly Unclassified until M3, distinguish exit/readiness, text + color statuses, safe TV projection, full scoped totals. New tests: stage coverage, permission/store isolation, recent exit, multiple ROs per vehicle, null evidence, incomplete data, read-only rendering, flag default/off.
- M2 reuse server-authorized commands; reject invalid/unsupported drag targets with reason and fix link; do not synthesize evidence or skip required stages. M3 additive only; M4 messages OFF by default; M5 exclude unverifiable metrics; M6 verify Classic and accessibility/performance.

Baseline test results and prerequisite issues are recorded in VERIFICATION-REPORT.md. Do not treat Step 0 as passed until the required clean regression evidence is available.
- Additional benchmark: Rapid Recon (https://rapidrecon.com/how-it-works/) documents real-time vehicle position and mobile access; Shopmonkey (https://www.shopmonkey.io/product/workflow) documents work-order movement, milestones and mobile status. Apply those capabilities to independent board projections and verified status rather than copying layout.

## M3 preparation (read-only, 2026-12-26)
- Additive Track, Milestone, and per-location Settings models; reuse enterprise command/audit ledger with scoped permission, expected versions, and idempotency. No new canonical stage, no Classic gate changes. Classification requires exact diagnosis/estimate/authorization evidence plus explicit verified safety, complexity, labor and expected completion evidence; missing is Unclassified. Estimated arrival from selected offers, not required-by dates; customer promise is not a repair forecast. Never silently classify or authorize work. Automatic recommendation/reconciliation uses durable current evidence fingerprint, not render-side writes.
- Parallel Cosmetic/Detail remains independent of title-only ShopReconParallelOperation. Start only with applicable approved scope; waiver is distinct and authorized; completion requires actor/evidence; changes/reopen preserve history. TMS QC acknowledgement must identify exact open milestone versions; Classic can proceed and actual Classic handoff may reconcile outstanding work as skipped, not Done. Confirm no write on read.
- Clocks use ordered canonical state events with contiguous verified interval history; unknown rather than inferred. Actual labor only from labor clock records, T2L from financial acquisition + frontline event, delays only evidenced. Efficient day-window overlap and union of intervals, holidays and DST/overnight tests. Use location calendar helpers where applicable, preserve unrelated SLA settings.
- Priority safety first; promise, sold/reserved, quick-turn and verified aging with expiring scoped override; no auto-dispatch. Capacity from real staff resources, availability and qualification/assignment evidence; distinct active ROs, unknown denominator explicit. Dispatcher daily duty or authorized fallback after 09:30, audit assignment; reuse Daily Priorities via links. All changes to be verified on disposable DB before M3 checkpoint.

## M6 continuation and release gate (2026-12-26)
- Core M3 dispatcher/job-fit, M4 internal alerts and simulated outbound/inbound ledger, and M5 historical reporting have been implemented. Preserve local checkpoint only; complete remaining live-provider publication, callback/approval-token integration, morning/staff routing, historical promise denominators, blocker-specific clocks and required scenario/role verification before a production release. No changes to Classic authority or stage semantics.
- Local Webpack production-mode build, final focused checks, synthetic full parts lifecycle and board desktop/mobile have passed. Full unit run had two sandbox path-induced glob failures, both corrected-path targeted reruns passed; repeat full suite with a normal TEMP/TMP path. All role and cross-workspace scenario gates remain explicit in ACCEPTANCE-CRITERIA.md.
- Classic intake retry reached the expected technician authorization check and received a correct 403: the shared regression database now has synthetic restricted locations from the M2 security test, and Classic intake selected a restricted location by default. Make the test explicitly choose its intended Minneapolis location and assert the persisted location, preserving the actual authorization gate.

### Acceptance continuation checkpoint
Close AC01/02/07 reopen projection, AC03/04/10 Lot/Detail duty boundary, AC08 original promise and named productivity, AC09 simulated signed callback and consent improvements with bounded tests. Shared-job guide time cannot be safely allocated to individuals; keep team metric and individual actual clocks. Require populated individual browser scenario, connected A-F scenarios and all role actions, per-blocker history, provider/ingress/email callback and operational alert integrations, exact release CI and separately authorized release/recovery; do not mark AC gates fully accepted from slices.

### Remaining acceptance after connected customer scenario
The connected C path now covers canonical intake to actual handover and replay-safe billing/closure; prior separate reopen and Classic parts coverage remain. Complete connected A/B inventory journeys and D/F role/action combinations, not merely isolated feature tests. Current blocker ages are evidence-bound; introduce historical start/resolve recording only through canonical event ownership, not guessed stage duration. An internal scheduling target is not a revised customer promise: add a shared audited revision workflow if implementing R9 revised-commitment performance. Complete remaining morning/staff summary, provider publisher and signed email callback/secure ingress under independently controlled integration configuration; do not send real messages or expose public routes as part of local verification. Final build/CI and recovery exercise required before release.

### Next release verification after recorded history checkpoint
Both successful inventory pathways now pass real isolated workflow tests. The Full path is not yet the complete complex exception scenario: partial approval/revision, sublet, parts return and failed QC/rework remain to exercise together, plus actual frontline readiness via the existing inventory lifecycle. Verify the all-role action matrix, promise UI, exact revision regression/build and external integration/recovery gates before claiming M6 acceptance. No real external channels may be enabled without approved and verified secure provider integration.

### Remaining final gate
All three successful connected pathways (Rapid, Full, Customer) and the important exception segments now have local evidence. The final combined complex browser variants and exact release CI/build/recovery remain, and real external integration requires separately approved secure configuration. Keep Classic as the authoritative record and all external sending OFF until the external release gate is met.
- Final local production-mode Webpack build and corrected-temp regression passed; exact clean CI, realistic production-mode load/concurrency, integrated complex browser and recovery evidence remain release gates.


## Master compliance and final acceptance follow-through
- Implemented local visual and movement slice: six full-card tones, priority semantics, exact valid destination, confirmation and unchanged canonical authorization. Full Step 0–M6 gap inventory: FINAL-ACCEPTANCE-AUDIT.md.
- Continue with remaining My Work shortcuts, saved views/position, combined complex browser journey and remaining reporting/production readiness checks before final release decision. Outbound provider integration and actual delivery remain separately gated; do not switch production or retire Classic.

### M2-M6 updated closure checkpoint (2026-12-26)
My Work Flag/Photo and same-order complex browser/HTTP exception journey are verified; local recovery drill and independent review are complete. Complete fresh regression and production-mode build/load verification, broader M5 historical cohort acceptance, Linux CI and exact revision release verification. M4 now has dedicated injected-provider and exact ephemeral approval-link boundaries; durable live publishing, staff transport, reviewed ingress, approved credentials and independently authorized canary delivery remain before external activation. Keep Classic available and outbound switches OFF.
- Exact current full regression/build and local production-mode concurrent warm benchmark now green. Proceed with durable M4 publisher and staff delivery orchestration under isolated, explicit injection, then dedicated provider configuration/security review, real approved canary and native Linux CI before release. Final production signoff must use an exact committed revision and maintain the approved Classic coexistence.

### Remaining release sequence (2026-12-26)
Durable M4 customer and staff email paths and expanded M5 historical cohort acceptance are implemented locally. Keep external channels OFF. Run exact branch Linux CI via draft PR only; arrange dedicated isolated server configuration and approved test recipient, then independently verify canary and callback ingress. Close remaining staff SMS enrollment/provider and template acceptance gaps; require management release approval before any merge/deployment.
