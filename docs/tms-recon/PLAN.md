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
