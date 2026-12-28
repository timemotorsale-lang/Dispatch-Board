# TMS Shop & Recon — Enterprise Operational Excellence Implementation V2.0

**OFFICIAL GOVERNING IMPLEMENTATION SPECIFICATION — APPROVED SCOPE**

| Document control | Value |
| --- | --- |
| Organization | Time Motor Sales |
| Authority | General Management / Eli Aswan |
| Document ID | TMS-SR-EOE-V2.0 |
| Version | 2.0 |
| Approval date | December 27, 2026 |
| Repository | timemotorsale-lang/Dispatch-Board |
| Implementation branch | `codex/vehicle-recon-refinement` |
| Audited baseline | `a766027` — Add Shop and Recon authorizations, comeback and customer intake workflows |
| Scope status | Approved by owner; all 12 improvements included |
| Execution status | Implementation authorized; incremental work in progress; see V2.0 evidence appendix |
| Release status | No commit, push, merge, production migration, deployment or external message activation authorized by this document |

## 1. Purpose and authority

This is the single document of truth for the next TMS Shop & Recon refinement, recording all twelve improvements presented in the Advanced Enterprise Refinement Audit and approved by the owner. Development must implement these requirements together without drifting into a redesign or unrelated features. The application must become an interconnected, intelligent operational tool for dealership inventory reconditioning and public-facing repair, with fewer clicks, handoffs and repeated entries.

This document supplements the [Master Specification](MASTER-SPECIFICATION.md), [Enterprise Refinement Review](ENTERPRISE-REFINEMENT-REVIEW.md), [Enterprise Refinement Standard](../ENTERPRISE_REFINEMENT_STANDARD.md) and [Enterprise Optimization Constitution](../ENTERPRISE_OPTIMIZATION_CONSTITUTION.md). Earlier approved safety, business, role, record, permission and release requirements remain effective. Where an earlier design uses obsolete navigation, V2.0 governs this refinement only. Material conflicts require owner resolution rather than silently relaxing controls. Approval of recommendations is not approval of every possible technical implementation, financial policy or activation. Acceptance criteria translate the approved outcomes into testable requirements.

## 2. Governing principles and boundaries

1. One canonical vehicle identity; display authorized VIN, color, year/make/model and stock where applicable, and customer name for customer work. Explicitly mark unknown data, never fabricate or disclose beyond permission.
2. One active RO per vehicle: add concerns to active RO, create new RO after closure. Legacy duplicates require explicit governed resolution, not silent deletion or auto-closure.
3. One trackable record per concern, one accountable owner for current action. Preserve original intake complaint, repair jobs, estimates, approvals, custody, costs and audit history.
4. One authoritative repair infrastructure across TMS Shop & Recon and Classic. Reuse canonical services, forms, records, permissions and transitions; never retire or duplicate them.
5. Compact responsive tools, visible next action, progressive disclosure, accessible controls, truthful counts/statuses, minimal navigation and typing. Do not add decorative dashboards.
6. Distinguish planning, actual custody, diagnostic consent, repair and purchasing authorization, technician completion, QC, billing, physical handover and frontline readiness. Never infer or bypass one from another.
7. Preserve owner-approved stall policy: one business day without recorded stage progress, advisory and configurable per store; internal stage aging in business hours, total turnaround in calendar time; customer promises retain actual deadlines. No unauthorized change to calendars or thresholds.
8. Preserve organization/location/role/field/financial permissions; fail closed on constrained grants where necessary, exact identity checks, version/concurrency checks and idempotent commands; auditable actor, reason, time and source. No credentials exposed.
9. Borrow enterprise workflow principles, not proprietary UI or data; preserve TMS branding, routes and rollout switches. No external messaging or vendor access activation without separate authorization.
10. Testing uses isolated local fixtures, no production data changes or fabricated history. Report any unverified capability plainly.

## 3. Target navigation and shared experience

Top-level navigation: **Work Queues | Customer Shop | Shop Dispatch | Authorizations | Parts Operations | Outside Vendors | Performance**. Parts Operations is the only new top-level workspace. Appointments, Labor Guide, Diagnostics, Inspections, Warranty & Comebacks, Claims, Billing, History and Settings are contextual tools, not additional dashboards. Preserve Classic and permission-aware links, Board/List, saved views, filters, Search, My Work, actionable status/stage queues and compact cards.

Retain selected vehicle/RO through internal navigation. Contextual actions open the correct record and meaningful stage and return to originating queue, filters and position where feasible. Compact persistent record header with current action, accessible mobile/keyboard controls, concise frequent actions and secondary tools in overflow. Consolidate shared navigation where practical rather than duplicating bars.

## 4. Twelve approved improvements and acceptance requirements

IDs below are stable traceability keys. All twelve are required; explicitly conditional external capabilities must remain disabled unless separately authorized.

### V2-01 — Unified Repair Order Workspace (Critical)

**Outcome:** Work from one central RO without repeatedly identifying the vehicle.

- Owner amendment: retain the existing RO Workbench as the primary execution tool. Add a complementary compact **RO Overview** link inside its top-right Tools menu; show VIN/color, stock, customer when applicable, RO, owner, actual custody, status and next action. Preserve the existing workbench layout and all actions; do not replace it.
- Contextual tools: Overview, Inspection, Diagnostics, Estimate, Authorization, Parts, Repair jobs, Outside vendors, QC, Documents, Billing and History; reuse original canonical tools and records. Respect permissions.
- Preserve vehicle, customer and RO context; restore originating queue, filters and position; protect drafts and show truthful save/error state.
- **Acceptance:** Open correct RO directly from list or search, switch applicable work areas and return without reselecting identity. Test inventory/customer, old/new ROs, mobile, keyboard and Classic interoperability. Wrong/unauthorized IDs cannot reveal or edit data.

### V2-02 — Concern-to-Resolution Management (Critical)

**Outcome:** Every reported issue is recorded once and tracked to disposition.

- Move beyond note-only additional concerns to individual trackable entries using suitable existing canonical data, or a backward-compatible extension if needed. Retain original complaint and notes without inventing history or rewriting approved scope.
- Each concern tracks source, description, owner, next review, and disposition (reported, diagnosing, awaiting decision, approved, repair, resolved/QC, declined/deferred or existing equivalents). Link inspection/diagnosis, recommendation, estimate line/version, authorization, parts, jobs, technician and QC as evidence becomes available.
- Additional concerns on active RO become advisor-review work, never automatic authorization. Keep original approved jobs intact when supplementary work is proposed. Fresh RO only after closure.
- **Acceptance:** Record distinct concerns; resolve one while another awaits approval. Add new issue without altering approved scope or original complaint; verify separate status/owner and safe retry. Reject mismatched identity/location and stale version. Verify governed approval before new work and historical linkage to subsequent visit.

### V2-03 — Dedicated Parts Operations Workspace (Critical)

**Outcome:** One compact operational queue for parts managers, without opening every vehicle.

- Owner amendment: preserve the existing Parts workflow and ledger. Add a complementary **Parts Overview** link in the RO Workbench top-right Tools menu for that RO only, distinct from the cross-RO Parts Operations workspace. Use canonical permissions and link to existing actions.
- Integrate existing parts, procurement, receiving and return/credit records: parts needed, awaiting purchase/approval, ordered, backordered, received, ready for repair. Show exact vehicle/RO/job, part/quantity, owner, supplier, ETA and blockers.
- Direct action for recorded sourcing/quotes, purchase authorization, ordering, ETA, partial/full receiving, verification/allocation, delivery to outside vendors, use/return, cores and credits. Distinguish received, allocated, used and delivered. Preserve ledger/procurement authority; no fabricated supplier availability or unauthorized integrations.
- Show estimated, committed and recorded actual costs where authorized; job readiness is evidence-based, not inferred from PO presence.
- **Acceptance:** Follow a demand through approval, order, backorder, receipt, allocation, vendor delivery, use/return and credit; verify quantity, financial deduplication, job readiness, permission/scope, actionable counts and pagination.

### V2-04 — Shop Dispatch / Technician Workstation (High)

**Outcome:** Personal prioritized execution queue and real workload visibility for dispatchers.

- Manager assignment/workload view and compact technician workstation with assigned job sequence, vehicle, concern/scope, authorized work, estimated/actual recorded labor, parts readiness, blockers and next job. Reuse canonical dispatch, qualification, assignment and labor-clock records.
- Eligible Start/Pause/Resume/Complete, report blocker, add finding/photo and submit QC. Separate waiting from active labor; capacity unknown when unverified. No automatic assignment or authorization based on rankings.
- **Acceptance:** Dispatch authorized job to qualified staff, verify personal queue, labor-clock history, blocker and resolution, QC handoff, reprioritization, role/invalid state, concurrency/retry, and no inflated labor or bypassed approvals.

### V2-05 — Customer Shop Appointment & Planning Desk (High)

**Outcome:** Plan future service and preliminary estimates without false custody or duplicate records.

- Integrate existing Appointment Command Center, identity records, capacity and preliminary estimates. Recognize inquiry, estimate-only, scheduled, expected today, actual arrival, waiting/overnight, rescheduled and no-show where recorded.
- Search/create governed identities, schedule or reschedule appointment with concern retained. Actual arrival links existing active RO or creates new RO after closure with appointment reference. Preliminary estimate without arrival remains permitted.
- **Acceptance:** Inquiry/estimate-only and booking do not record custody; reschedule/no-show, then check in at actual arrival retaining identity and concern. Reuse active RO; preserve history and location/capacity rules. No unintended reminders/messages.

### V2-06 — Digital Inspection & Estimate Integration (High)

**Outcome:** Findings transfer directly into reviewed recommendations and estimates without retyping.

- Reuse inspection versions, evidence tools and applicable official Time Motor Sales Vehicle Inspection Checklist; verify actual approved template before importing or altering it. Version templates/findings, capture Pass/Attention/Failed/Not inspected or existing equivalent, photos, notes, severity and recommended action. Missing inspection is not a pass.
- Link finding to concern, labor/part recommendation and proposed estimate line via deliberate deduplicated transfer; retain history, existing draft/revision and authorization rules. Reuse licensed/authorized labor guide and service templates; no automatic charges or approval.
- **Acceptance:** Record passing, recommended and failed items with evidence; transfer selected findings exactly once, revise without losing history, approve/decline independently and follow up on deferred work. Verify mobile photo, print/preview where applicable, and safety/QC gate.

### V2-07 — Authorization Intelligence (High)

**Outcome:** The right decision-maker can promptly decide outstanding work with all evidence.

- Enhance actual Authorizations with age, responsible decision-maker/follow-up owner, revision, approved vs outstanding scope, expiry, supporting photos/estimate/notes and next action. Distinguish pending, partial, approved, declined, deferred, expired, revoked; preserve exact line/revision and recorded decisions.
- Show original approved scope and incremental supplement separately. Include properly scoped closed RO historical search and relevant insurance/warranty decisions through Claims Desk. Preserve existing diagnostic consent, customer/inventory quote, vendor and purchasing approval surfaces; no duplicate authorization engine. Use existing escalation rules, not new thresholds.
- **Acceptance:** Exercise diagnostic consent, partial/declined/deferred/accepted estimate, expired/revised estimate, supplement, purchase, historical closed RO and applicable claim decision. Correct actor, financial redaction, counts, no silent or stale approval, audited retry, original evidence retained.

### V2-08 — Outside Vendor Collaboration (High)

**Outcome:** Internal and outside work share the same accountability without false custody.

- Enhance existing vendor workbench and queue: planning, actual receipt/transport, damage inspection and photos, estimate/parts list, decision/supplements, parts ordering/delivery, progress/blockers, completion, invoice, physical return and QC. Accountable dealership advisor, vendor, actual location, target/follow-up and progress visible.
- Staff record/review vendor-submitted information through existing authorized methods and manage parts delivery separately from dealership receiving. Vendor completion does not imply return, QC, invoice settlement or frontline readiness. Preserve source-vendor vs dealership custody truth.
- Future restricted vendor portal is conditional: prepare compatible internal workflow and security design (assignment/tenant restriction, revocation, audit, no inappropriate identity/financial data); implement internal collaboration first. External portal or messaging requires separate owner-approved security/access review and activation.
- **Acceptance:** Planned case through actual receipt, inspection, estimate/approval, partial parts delivery, supplement, progress, completion/invoice, actual return and QC including failed-QC rework. Direct-from-auction path leaves dealership custody unrecorded until actual receipt. External access remains off by default.

### V2-09 — Service History & Deferred Work (High)

**Outcome:** Instantly find previous work and safely transfer outstanding recommendations.

- Integrate existing Customer 360 / Vehicle 360 records into intake, appointment and RO. Show previous RO/jobs, diagnoses, inspections, installed parts, mileage, warranty/comeback links, prior costs when authorized, and outstanding/declined/deferred recommendations. Distinguish vehicle-specific and customer-wide history. Preserve original historical records.
- Search by authorized identity, dates and status; transfer selected deferred recommendation into active RO or new RO after closure with original source link and fresh estimate/authorization when necessary. No duplicate or automatic authorization from historical records.
- **Acceptance:** Find correct vehicle among similar customer vehicles and comprehensive history beyond recent records, select a deferred recommendation and link new concern while preserving closed RO, verify no duplicates on retry, identity/ownership and permission redaction. Never fabricate past work.

### V2-10 — Customer Communication & Delivery Center (Medium–High)

**Outcome:** One service conversation and evidence-based delivery process per RO.

- Reuse existing communication and customer-promise infrastructure for timeline, internal notes, due updates, estimate/approval follow-up, repair progress and pickup readiness. Preserve actor, consent, recipients, communication evidence/status. Draft/manual actions must be truthful; do not represent simulated messages as delivered.
- Distinguish technical completion, QC pass, finalized invoice, actual payment or authorized billing arrangement, and physical release. Inventory handoff/frontline readiness are separate. Link existing billing/QC/release tools without bypassing requirements.
- External SMS/email/callbacks remain OFF. Activation needs explicit owner authorization and provider/consent/security verification.
- **Acceptance:** Review/draft/record internal update with no external delivery, complete QC/billing and payment or approved arrangement before physical release under existing controls. Test missing evidence, retry, duplicate financial posting prevention, separate inventory path and unchanged communication flags.

### V2-11 — Financial & Performance Intelligence (High)

**Outcome:** Distinguish inventory turnaround/cost from public shop revenue and profitability.

- Enhance existing Performance, not another dashboard. Inventory: acquisition-to-frontline calendar time, days in recon, estimated/actual cost per vehicle, cost variance, vendor turnaround, parts delays, verified frontline-ready count. Customer Shop: average RO, parts/labor gross profit, estimate approval rate, technician efficiency, comeback cost and revenue per billed labor hour where sufficient valid data exists.
- Document cohort/time period, denominator, source, exclusions, freshness and missing facts for each measure; unknown is not zero. Differentiate estimated, committed, incurred, billed and collected; reconcile to canonical financial, inventory and job records. Avoid double count across revisions, returns or linked corrective ROs. Preserve approved business/calendar clocks, actual promises; no punitive automation or unsupported rankings. New material accounting/target policies require approval.
- **Acceptance:** Reconcile metrics against known fixtures including missing costs/time, partial approvals, returns/credits, cancelled/reopened orders, multiple vendors, warranty/comebacks and completed work. Scope and monetary redaction; drilldown agrees with source records; meaningful empty state; no invented history or measured claim.

### V2-12 — Navigation, Performance & Reliability (Critical)

**Outcome:** Enterprise-scale performance, consistency and safe navigation.

- Replace upfront unbounded active customer/vehicle directory loading with authorized server-side search, pagination and exact identity fetch; support comprehensive historic lookup. Move broad filtering/paging into DB or equivalent bounded projection when safe, retaining correct full scoped counts. Avoid per-row queries and duplicate requests; measure representative scale before/after, never trade permission security for speed.
- Ensure additional concerns become actionable per V2-02, closed authorization history per V2-07 and paginated/comprehensive comeback lookup. Consolidate shared navigation, stabilize column menu and compact responsive UI; verify keyboard, loading/error, no-match and contextual return. Preserve saved user-specific preferences; design and implement authorized cross-device synchronization where feasible without PII, subject to security/retention, and report if unverified.
- Run realistic lifecycle/role/location, permission, duplicate/concurrent command, failure recovery and Classic compatibility checks; record evidence and decisions per phase. Preserve deployment workflow; no production data backfill by default.
- **Acceptance:** Large synthetic dataset: correct full counts/queue links, usable search/filter/paging, no truncated eligible history, measurable performance, mobile/keyboard dark/light, preserved preferences, safe direct URLs, stale versions, uncertain writes/retry and error/empty states. Compare steps/time to baseline without invented targets. Critical unverified checks block final readiness.

## 5. Execution plan — four phases, one consolidated implementation

The phases organize dependencies, evidence and execution, not separate releases or commits. The owner may review progress at any time. Once implementation is separately instructed, proceed continuously across all four phases on the named branch, retaining uncommitted changes for consolidated owner walkthrough. Do not commit each phase. No push, merge or deployment without explicit instruction. Verify each phase before relying on it and maintain an evidence record.

| Phase | Approved IDs | Completion evidence |
| --- | --- | --- |
| 1 — Workflow continuity | V2-01, V2-02, V2-09, navigation foundation of V2-12 | Context retained, concern resolution and history linkage verified; existing RO and Classic preserved. |
| 2 — Production efficiency | V2-03, V2-04, V2-05, V2-06 | Parts queue, technician workstation, appointment planning and inspection-to-estimate verified with isolated records. |
| 3 — Operational control | V2-07, V2-08, V2-10 | Approval/decision history, internal vendor lifecycle, communication and delivery verified; external channels remain off. |
| 4 — Enterprise optimization | V2-11, remaining V2-12, integrated regression of all 12 | Reconciled metrics; access, performance, recovery and role-based browser walkthrough; consolidated implementation review. |

Dependency rule: inspect existing schema/services before deciding on extensions. Context/concern identity precedes downstream transfers; billing/KPI projections consume verified canonical events. If migration necessary, use backward-compatible changes, test isolated data, document recovery; do not execute against production without separate authorization. Do not omit phases or declare completed based on another phase's progress. Update the existing official review, decision and verification records at checkpoints, referencing stable V2 IDs.

## 6. Public enterprise benchmark rationale

These publicly documented examples informed the approved audit. They are workflow references rather than designs to copy, proprietary databases, a product endorsement or proof of feature parity.

- **CCC ONE:** [Repair Workflow](https://www.cccis.com/collision-repairers/shop-management/vehicle-workflow), [Repair Plan](https://help.cccis.com/static/ccc_one/training/CreateRepairPlan.pdf), [Parts](https://www.cccis.com/collision-repairers/parts). Connected repair context, work planning, and parts-to-estimate/production coordination.
- **Tekmetric:** [Technician Board](https://support.tekmetric.com/hc/en-us/articles/1500008658441-Tech-Board-Navigation), [Job clock](https://support.tekmetric.com/hc/en-us/articles/360040457873-How-to-Use-Job-Clock-Technicians), [Authorization](https://support.tekmetric.com/hc/en-us/articles/4421125978391-Digital-Signatures-Declined-Jobs-Authorization-Process), [Job history](https://support.tekmetric.com/hc/en-us/articles/1500005607482-How-to-Access-Job-History), [Scheduling integration](https://www.tekmetric.com/integrations/autoops). Technician workload, job decisions, historical context, appointment and deferred-work principles.
- **Shopmonkey:** [Inspection items and reusable services](https://support.shopmonkey.io/hc/en-us/articles/43553515271572-DVI-Master-Series-Aligning-Inspection-Items-with-Canned-Services). Inspection-to-recommended-service linkage and deferred-work follow-up.
- **Rapid Recon:** [Vendor Advantage](https://rapidrecon.com/the-next-rapid-recon-announces-vendor-advantage-a-free-feature-upgrade-to-help-auto-dealers-and-their-vendors-achieve-faster-speed-to-sale/), [Time-to-line culture](https://www.rapidrecon.com/wp-content/uploads/2021/03/How-to-Establish-a-Recon-Time-to-Line-Culture-2.2021.pdf). Stage ownership, vendor coordination and time-to-line evidence.

## 7. Consolidated acceptance and owner review

Before substantive edits: verify baseline `a766027` or explicitly approved successor, branch and existing work; read repository and applicable skills guidance; map each approved ID to existing records/services, roles, baseline behavior and acceptance tests; identify security/migration or policy conflicts. Approval of this document does not itself start implementation.

Final acceptance requires a traceability checklist: for each ID report verified / partial / blocked / not started, source paths, tests, measured baseline vs result where useful, constraints and deviations. Do not claim completion when essential checks were skipped. At minimum:

- Representative desktop, mobile, keyboard, light/dark and zoom workflows; realistic populated and empty/failed states; correct identity, return, status and counts.
- GM, service/inventory manager, advisor/front desk, technician, parts staff, lot/detail and relevant restricted-location/financial-read roles, using existing real permissions rather than invented grants.
- Full customer lifecycle, inventory lifecycle, outside vendor lifecycle, comeback linking original/corrective RO, deferred concern, purchase/receipt/return chain; test approved/denied/partial outcomes, failure and retry, concurrency/stale version, historic records, receipt/QC/release separation and authorized billing reconciliation.
- Run relevant unit/integration/browser tests, lint, TypeScript and build, plus applicable full CI gates when available. Record commands, tested revision, actual results, remaining blockers. Critical skipped/failed checks mean readiness unverified.
- Local consolidated review on existing `localhost:3000` where safe, isolated data and no external messages. If unavailable, report actual blocker, not an unannounced production substitution.
- Independent review of sensitive authorization, identity/custody, financial, permission and retry changes per repository standard. Confirm original records, Classic and unrelated modules preserved.

**Release control:** The owner reviews the entire V2.0 implementation before one consolidated code commit. Commit only the intended files after explicit instruction. Push, merge, production migration, deployment and external feature activation require separate authorization and release gates. Local review success is not production activation.

## 8. Implementation traceability sheet (initial status)

| ID | Approved enhancement | Phase | Initial status |
| --- | --- | --- | --- |
| V2-01 | Unified RO Workspace | 1 | In progress; see candidate review |
| V2-02 | Concern-to-Resolution | 1 | In progress; see candidate review |
| V2-03 | Parts Operations | 2 | In progress; see candidate review |
| V2-04 | Technician Workstation | 2 | In progress; see candidate review |
| V2-05 | Appointment & Planning | 2 | In progress; see candidate review |
| V2-06 | Digital Inspection & Estimate | 2 | In progress; see candidate review |
| V2-07 | Authorization Intelligence | 3 | In progress; see candidate review |
| V2-08 | Outside Vendor Collaboration | 3 | In progress; see candidate review |
| V2-09 | Service History & Deferred Work | 1 | In progress; see candidate review |
| V2-10 | Communication & Delivery | 3 | In progress; see candidate review |
| V2-11 | Financial & Performance | 4 | In progress; see candidate review |
| V2-12 | Navigation, Performance & Reliability | 1 and 4 | In progress; see candidate review |

Status refers to this V2.0 implementation, not whether baseline functionality already exists. Update implementation status/evidence in the existing review/verification records or labeled V2.0 appendix rather than silently rewriting approved requirements.

## 9. Change control and exclusions

- Only the twelve approved IDs are in scope. Other requests go to future backlog; only owner may expand the scope. Routine technical/reuse decisions that do not change requirements can be documented by engineering.
- No replacement DMS, duplicate customer/vehicle database, second RO engine, duplicate parts ledger or billing engine, new external vendor/supplier integration, automated warranty liability decision, external message sending, or production configuration modification under this document. Conditional vendor external access is not a release requirement without separate approval. No proprietary UI or data copying.
- Record material ambiguities (concern model, historical reconciliation, KPI denominator, preference synchronization/retention) in decision log. Use existing policy where established; ask owner for material new business/safety/security policy instead of inventing it.
- Effective as approved V2.0 scope on December 27, 2026. Record later evidence in review/verification files, not by silently changing scope. This document is the governing source for the next implementation.

**End of governing specification — TMS-SR-EOE-V2.0**
