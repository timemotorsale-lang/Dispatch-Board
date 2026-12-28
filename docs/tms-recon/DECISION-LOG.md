# TMS Recon decision register

The master specification is normative. Record management-approved material deviations here before changing it. Technical implementation details may be resolved conservatively within the contract; record evidence and rationale. Do not use this register as authorization to activate production.

| ID | Baseline decision |
|---|---|
| D1 | Separate technical completion, shop completion, actual customer handover and inventory frontline readiness; T2L stops only at verified frontline readiness. |
| D2 | Detail is shop-owned. |
| D3 | Inventory QC confirmation for open cosmetic/detail milestones in Recon only; no new Classic transition block. Record outstanding/skipped/waived distinctly. |
| D4 | Qualifying active-stage pauses; elapsed/T2L never paused; verified customer SLA. |
| D5 | Plan secure portal/webhook exposure, no network changes without authorization. |
| D6 | No automatic repair, purchasing, customer or financial approvals. |
| D7 | All authorized staff from first approved operational activation; no selected-staff-only pilot. |
| D8 | Interchangeable shared business records, not a second lifecycle. |
| D9 | Classic remains unchanged and available indefinitely; no automatic retirement. |
| D10 | Exactly one card per eligible RO; complete authorized totals, multiple ROs per vehicle distinct. |
| D11 | Same Dispatch Board login; existing roles and store scopes. |
| D12 | Communications triggered by verified canonical events across Classic and TMS Recon, not visual card movements. |
| D13 | Dedicated codex/vehicle-repair-refinement branch; base verified GitHub main 892aca980ce697679040b8a961fa3094832b7c4f. Optional subordinate branch only if needed. |
| D14 | Detail for inventory and requested customer work; cosmetic when approved scope calls for it. Parallel activities visible on one card. |
| D15 | TV displays vehicle operations only. |
| D16 | Post-shop expansion, Classic retirement, new intelligence/profitability databases out of scope. |
| D17 | SMS/email included in first approved release when integrated, verified and independently authorized; workspace, alerts, SMS, email controls separated; Collections unaffected. |
| D18 | One implementation run after authorization, quality checkpoints with local commits; no push, merge or deploy without separate authorization. |

## Decision/change entry template

Date; ID; requirement; current evidence; conflict or options; recommended resolution; owner; decision (pending/approved/rejected); approval evidence; implementation/test impact; affected document version and commit.

Pending technical determinations: actual stage mapping, existing model reuse, routing/sender readiness, migration compatibility, precise capacity calculation, and measured performance under representative conditions. Resolve during Step 0 or the applicable milestone, subject to STOP conditions.

### D19 — Narrow Classic baseline stabilization (2026-12-26)
Management explicitly authorized only the Step 0 corrections described in the preceding status report, then continuous M1–M6. Retain intended always-visible Classic inventory stage panel and replace the obsolete collapse assertion with stronger preview-only and canonical-state assertions. Investigate and restore the print authorization fee without bypassing any authorization or consent guard. No other Classic changes or test weakening. Local checkpoints only; no push/merge/deploy.

### D20 - Newly discovered Classic intake draft incompatibility (pending)
The clean browser run progressed beyond earlier failures and found that an existing localStorage draft can replace the explicitly supplied concern for a new intake of the same customer/vehicle. Source: service-intake-workspace.tsx draft restoration, which restores draft concern without validating incoming concern provenance. This is a separate Classic behavior issue. Proposed narrow fix rejects incompatible stale drafts while keeping explicit incoming concern and all existing database/authorization safeguards; management approval requested before altering this behavior. Unified parts test changes are synchronization only and preserve existing safety assertions.
- D20 approved by management on 2026-12-26: narrowly fix incompatible browser intake drafts, without modifying saved RO records, authorization, consent, or transition rules. Continue M1-M6 under existing gate policy.

### D21 — M1 conservative board security (2026-12-26)
The fixed board projection cannot yet honor arbitrary field/owner-specific repair-view grant combinations. Exclude a location from TMS Recon when an applicable active REPAIR_ORDER_VIEW grant has nonempty constraints; do not infer broader authority from role defaults. This can conservatively hide records from a constrained user who can still use Classic under its existing policy. Expired grants do not restrict the board. Per-record/field access may be added only with verified tests. Cross-store visit metadata is rejected and optional out-of-scope relationships redacted; current estimate total is evaluated against actual financial capability constraints. TV transmits only vehicle/operational data, no customer or owner identity, free-text action or amounts. No change to Classic permissions.

### D22 - Remaining M3-M5 conservative evidence and communications boundaries
Dispatcher confirmations verify current duty/attendance/capability at the canonical location and date, record responsibility rather than grant authority, and stale responsibility is never used. Job fit advises personnel only, not bay/tools/parts readiness. Alert system-generated entries attribute the exact evidence actor and explicit SYSTEM source, not a purported staff action; current exact cycle determines resolution. Internal alerts independently OFF by default, hold routine notifications outside staffed hours. No external provider is invoked; protocol adapters require injected transport and LIVE delivery remains blocked until separately verified integration. Historical report does not infer past customer promise changes or historic track from a later assessment; insufficient evidence is unavailable. Bounded query rejects truncation. User-authorized all-staff access remains subject to existing location and role permissions.

## 2026-12-27 — Direct supplier receipt exceptions and acceptance extension

- Management approved two rules: actual supplier prices differing from the PO require a manager to approve the documented actual price or confirm correction to the ordered price; damaged units must be quarantined/rejected and must never count toward repair readiness.
- Retain the original physical receipt, ordered/reported price and damage evidence. Hold the complete affected delivery until the manager reviews it (conservative default); credit only usable units to the exact vendor work/demand at review time. Do not create dealership stock, automatically issue a credit, or authorize repair/financial posting from this action. Receipt costing remains gross physical receipt; approved corrections adjust receipt total, not the original order amount. Historical clean receipt command payload remains replay-compatible.
- Explicit exception/manager review, current custody and authority checks, immutable discrepancy/review evidence, PO/demand/vendor lifecycle escape guards, and transactionally idempotent commands are required. Replacement material still needs separately governed purchasing or recovery; no automatic replacement PO or credit is implied.
- Benchmark pattern: Oracle NetSuite vendor bill variances and three-way match — compare ordered, received and billed quantities/rates; keep variance approval separate from physical receipt. Adopted the operational pattern, not the vendor interface.
