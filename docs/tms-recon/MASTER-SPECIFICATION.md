# TMS Recon — Enterprise Operations Master Specification

| Property | Value |
|---|---|
| Version | 1.0 |
| Date | 2026-12-26 |
| Owner | Time Motor Sales — General Management |
| Repository | Dispatch Board |
| Branch | `codex/vehicle-repair-refinement` |
| Route | `/recon-board` |
| Status | Official governing requirements; implementation not started |

This is the approved design baseline, not evidence of implemented features or permission to deploy. Read [PLAN.md](PLAN.md), [STATUS.md](STATUS.md), [CHANGELOG.md](CHANGELOG.md), [DECISION-LOG.md](DECISION-LOG.md), [ACCEPTANCE-CRITERIA.md](ACCEPTANCE-CRITERIA.md), and [VERIFICATION-REPORT.md](VERIFICATION-REPORT.md). The master specification governs TMS Recon; established repository-wide safety and architecture rules continue to apply. Record material deviations in the decision log and obtain management approval before changing the baseline.

## 1. Mission

Build a separate, independently navigable, fully functional card-based shop and reconditioning workspace. Improve repair turnaround, inventory time-to-line, staff accountability, parts readiness, customer commitments, quality control, operational prioritization, and communications. One authoritative repair infrastructure; two interchangeable operational experiences. A compact operational tool, not an oversized dashboard.

## 2. Architectural contract

- Preserve the Classic Vehicle & Repair Console indefinitely: Vehicle Registry, Vehicle 360, Inventory Lifecycle, Service Intake, Repair Workbench, Labor Guide, Estimates, Parts Operations, Diagnostics, QC, billing, documents, Vehicle Intelligence and Inventory-to-Frontline retain their existing presentation, behavior and transition rules. No forced migration or retirement.
- Use the existing authentication, vehicle, customer, repair order/job, estimate revision, authorization, parts, vendor, evidence, financial, assignment, lifecycle and audit records. Staff can create, start, update, reopen and finish work from either interface with no duplicated entry. Existing tools may be opened with the correct RO and return context.
- Board columns are a projection, never an independent lifecycle or a direct stage write. Moves (drag or buttons) use canonical authorized transition services/routes. On refusal keep the position, explain the blocker and provide the resolution link; no partial changes. Column movement alone is not a lifecycle stage event.
- Reuse server-side policies and version/concurrency checks. Enforce role/store boundaries, feature access and data redaction server-side. Board reads never mutate records. Protect historic estimates, approvals, payment and QC safeguards.
- Add only backward-compatible tables or optional columns; do not rename, remove or change existing field meaning. Verify backups before authorized migrations. Never duplicate orders, estimates, parts fulfillment, reservations, receipts, financial entries or notifications. Record actor, reason, timestamp and source (RECON_BOARD, CLASSIC or verified system source) on new typed events; preserve existing history.
- Use independently configured workspace, internal notification, SMS and email controls. Workspace OFF prevents access to TMS Recon endpoints/navigation but does not disrupt Classic or unrelated notifications. TMS-specific communications follow their independent state. Collections data and messaging settings are untouched.
- All authorized staff have access from day one of the first management-approved operational release, not just a selected pilot group. Existing role and store permissions still apply. External communications are included in the initial release when integration, consent, security and provider verification are sufficient and activation is authorized.
- No production data modification, network exposure, production feature setting change, external delivery, push, merge or deployment without explicit authorization. Local checkpoint commits are part of the later authorized implementation. This document creation does not start Step 0 or application implementation.

## 3. Engineering execution

Read repository AGENTS instructions and applicable Enterprise Refinement Standard / Enterprise Optimization Constitution. Apply benchmark-enterprise-workflows, build-and-verify-a-change, build-from-outcome, debug-and-verify-workflow, design-a-reliable-workflow, simplify-an-operations-workflow and craft-workflow-build-prompt; locate missing skills and record their impact. Review docs/benchmark/BENCHMARK.md if present. Benchmark documented capabilities from Rapid Recon, Tekmetric, Shopmonkey, vAuto, Mitchell 1, ALLDATA and CCC ONE without copying proprietary interfaces, content or databases.

When management authorizes implementation, run Step 0 and M1–M6 continuously in verified, small vertical slices. No routine between-milestone management approval; run applicable checks, fix failures, commit locally and update PLAN, STATUS, CHANGELOG and verification records at checkpoints. Resume from the first unfinished item after interruption. An unverified required check is not a successful checkpoint.

Stop and ask if a hard rule would be broken, a material audit assumption conflicts, migration would alter/remove existing data, a test can only pass by weakening protection, explicit authorization is required, a material policy conflict needs management direction, production workflows are threatened, or required verification cannot be completed through authorized means. Resolve ordinary ambiguity conservatively, record the decision, and continue.

## 4. Board and screens

Primary navigation: Board (default), My Work, Approvals, Performance, Settings. Contextual Parts, Classic, Vehicle 360 and other links. Header includes Dispatcher today and authorized Unmatched Messages. Board supports desktop seven-column display, compact list, mobile personal queue and read-only TV mode. Show one compact totals strip, not another dashboard.

| Column | Candidate canonical mapping to verify in Step 0 |
|---|---|
| Check-in | SERVICE_RECON_JOB_INTAKE, JOB_SCOPE_DEFINITION, WORK_ORDER_CREATION, VEHICLE_INTAKE_CUSTODY, SAFETY_MOBILITY_TRIAGE, INSPECTION_CONCERN_VERIFICATION, DIAGNOSIS; show exact sub-step |
| Approval | FINDINGS_REPAIR_PLAN, AUTHORIZATION |
| Repair | PARTS_RESOURCE_READINESS, DISPATCH_WORK_STAGING, REPAIR_EXECUTION, TECHNICIAN_COMPLETION |
| Cosmetic | Applicable open cosmetic milestone after verified technician completion |
| Detail | Applicable open detail milestone after verified technician completion |
| QC & Photos | QUALITY_CONTROL_ROAD_TEST; independent QC and photo indicators |
| Done | RELEASE_HANDOVER_READINESS, VEHICLE_HANDOVER_SHOP_EXIT and recent verified exits |

Map the actual canonical sixteen stages (including derived stages for older orders) after verification. Cosmetic and Detail are independent milestones, not new canonical stages. Show all concurrent activities on the one primary card; use deterministic Cosmetic-before-Detail projection when both remain open after technical completion. Preserve canonical stage even when visual placement differs.

Four lanes: Rapid Recon, Full Recon, Customer Repair (canonical customer origin), Unclassified (inventory awaiting material information). Expand, collapse, filter, save views, display totals and bottlenecks. Every eligible authorized RO appears once, even when several ROs share a vehicle. Counts cover the complete scoped dataset, with pagination rather than the truncated advisor list.

Cards: year/make/model, stock or VIN suffix, RO number, lane, owner, exact stage/sub-step, stage time, total age or promise date, estimate total if permitted, approval, parts readiness, blockers, parallel milestones, QC, one best next action. Expand history/details when needed. Example actions: Open in Classic, Vehicle 360, create/revise estimate, authorization, assignment, diagnostics, Needed Parts, Parts Search Workbook, Buy & Receive, Use & Return, vendor work, progress, photo/document, QC, timeline. Drag/drop with equivalent keyboard and mobile actions. No duplicate forms. Ensure creation via existing intake is reachable directly from TMS Recon.

Search full/partial VIN, year/make/model, stock, RO number, customer name and assignee. Filters: lane, owner, column, overdue, parts, approval, vendor, QC, promises, recently completed. Return to prior view/filter/position; refresh via verified existing mechanism (initially ~15 seconds) without losing drafts. My Work: own authorized cards in priority order; Start, Update, Done, Flag, Photo; keep routine actions short and touch targets ~48px. Approvals: estimate amount, undecided lines, photos/evidence, Rapid cap and aging. Admin-only settings. TV: read-only, large legible vehicle-only operational data, no personal contacts, messages or restricted financial information.

Visual style: compact and consistent with existing Dispatch Board. Green ready/completed/within target; blue active; amber waiting or at target; red overdue/failed QC/critical; gray pending/unclassified/unavailable; purple specialty/vendor work. Use text/icons as well as color, concise actions, progressive detail and actionable compact charts.

## 5. Four completions

Technical repair completion is evidenced by technician completion. Shop completion requires applicable existing shop, QC and release evidence. Customer handover means actual customer release. Inventory frontline readiness means canonical InventoryUnit FRONTLINE_READY. Do not infer actual handover from release readiness or frontline readiness from RO closure. In Done, distinguish Ready for pickup, Ready for inventory handoff, Awaiting release, Shop handoff completed and Customer handover completed. Only verified completion events count as completed; retain recent exits for seven configurable days.

## 6. Data additions and defaults

Reuse existing models first. Inventory Recon Track UNCLASSIFIED/RAPID/FULL with reasons/history. Parallel COSMETIC/DETAIL milestones: Required, Not required, In progress, Blocked, Done, Reopened, Waived by authorized staff, Skipped in Classic. Owner, repair scope, evidence, optional vendor reference, start/finish, waiver/skip reason where available, actor and source. Evaluate ShopReconParallelOperation. Admin settings and typed audited events; not stage transitions.

| Setting | Initial configurable default |
|---|---|
| Rapid cap | $1,000 (100000 cents) |
| Rapid expected parts wait limit | 3 business days |
| Customer capacity reservation | 40% advisory |
| Approval escalation | 240 and 480 business minutes |
| Done retention | 7 days |
| Aging amber / red | 100% / 150% of target |
| Business hours | Mon–Fri 09:00–18:00 America/Chicago |
| Dispatcher fallback | 09:30 local |

Configure lane/column targets, holidays, business-hour calendars, WIP, notification rules and dispatcher settings; preserve production-wide existing SLA and hours unless separately approved.

## 7. Operational requirements

**R1 Classification.** Require diagnostic certainty, costs, estimated labor, complexity, expected completion, parts and sublet availability. Structural, airbag/restraint, flood or high-voltage concerns favor Full and cannot be overridden merely for classification. Missing material data remains Unclassified. At authorization and supplements reevaluate; verified threshold/parts delay may escalate Rapid to Full automatically. Authorized Full-to-Rapid exception with reason, including straightforward work over cap. Classification never authorizes work or spending.

**R2 Blockers.** Show all verified parts, customer/management approval, diagnosis, capacity, sublet, title (inventory), failed QC and missing evidence blockers; responsible person/department, duration if known and link to resolve. Reuse Active/Waiting/Blocked/Paused/Rework operating states. Title/readiness remains a separate exception unless existing domain policy requires a shop block. Avoid double-counting parts reservations/receipts.

**R3 Clocks.** Separately show elapsed, business-hour stage, active operational, parts/approval/vendor waiting, paused, actual recorded technician labor and acquisition-to-frontline. Pauses apply only qualifying stage clocks; never pause total elapsed or T2L. Efficient day-window overlap calculation, union of overlapping delays, holidays, overnight, DST, reopening. Cache historical intervals, not frozen live clocks. No fabricated labor or timestamps. Missing acquisition date means T2L unavailable; show recorded workflow age separately. Use existing customer SLA clock for promises.

**R4 Priority.** Safety exceptions first, overdue customer promises, promises due today, sold/reserved inventory, Rapid opportunities, aging work, Full and remaining. Within eligible tiers prioritize rework/QC returns, overdue, near targets, oldest and ready work. Prevent starvation (consider red for two business days as escalation guidance) without overriding safety; reasoned expiring dispatcher overrides. Explain recommendation; never authorize or automatically dispatch based only on rank.

**R5 Workload.** Use actual staff availability, roles, qualifications where recorded, assignments, active jobs, estimated remaining labor and commitments. Advisory fallback two active ROs per available qualified worker, configurable; not active user accounts. Amber capacity warnings, no automatic blocks. Suggest customer work when capacity reservation unmet; use existing assignment authority.

**R6 Approvals.** Queue blocked cards; inventory to authorized service/inventory manager, customer follow-up to assigned advisor. Preserve exact revisions, individual lines, partial/rejected/approved and additional work decisions/evidence. Approved jobs proceed independently as existing rules and safety allow. Escalate after 240/480 business minutes (initial GM then dispatcher routes, verify authority), once per level per unresolved approval cycle. Never automate decisions.

**R7 Milestones.** Detail shop-owned for inventory and customer requests; Cosmetic when approved cosmetic or sublet body scope applies. Permit appropriate parallel work after authorization; one primary RO card with all open activities. Inventory move into QC with open milestones asks for confirmation only in TMS Recon; record employee/time/step/reason where applicable. Classic can continue under existing rules; outstanding activities remain visible and can become Skipped in Classic on exit, never silently Completed or Not Required. Authorized waiver distinct; preserve original QC checklist, optional wipe-down reminder.

**R8 QC.** Show pending, in progress, passed, failed, rework and reverification. Keep failed QC visible until canonical resolution, preserve historical results and alert dispatcher once on verified second failure in applicable repair cycle.

**R9 Performance.** From verified events: open/completed, median and slowest 10% T2L by track, intake/inspection/approval/repair/shop breakdown, days by column, approval/parts/vendor wait, active operational time, first-pass QC, rework/comebacks, customer on-time and technician productivity from existing labor records. Aging bands same day, 1–2, 3–5, 6–10, 11–15, 16–30, over 30 days. Every actionable metric drills to actual records; historical baseline and data coverage. Charts, not fiction; insufficient verified data displayed as unavailable.

**R10 Alerts.** In-app assignment, approvals, received/late parts, deadlines, overdue, failed QC, rework, ready. Acknowledge, resolve, route responsible employee and escalate. Durable event-key deduplication plus optional 30-minute noise suppression. Hold routine staff alerts outside business hours, permit authorized urgent internal escalations. Management morning summary email and staff SMS escalation only through verified controls.

**R11 Dispatcher.** Reuse Duty/UserDuty if suitable; show assigned dispatcher. If absent after 09:30 use authorized Service Department Manager fallback. Audit assignment and responsibility.

**R12 Shop Focus.** Optional board filter for today's customer promises, quick-turn opportunities, parts-ready work, approvals, near completion and critical exceptions; clickable scoped orders. Reuse Daily Priorities rather than duplicate tasks.

## 8. Communications (day-one capability)

External SMS and email are part of M4 and the initial operational release, contingent on integration readiness and explicit production activation. Independent OFF / DRY_RUN / LIVE semantics; OFF in development, dry-run never invokes a provider to send real messages. Board switch does not implicitly alter external transmission or unrelated Classic/Collections processes.

Use durable canonical business events from either interface, never visual card movements. Customer messages: estimate available/request approval, appropriate repair progress and QC, ready for pickup. Routine progress maximum one per business day initially; verify recipient, current RO/estimate/token state, consent/preferences, frequency, Central Time business hours and message relevance immediately before delivery.

Reuse verified Twilio and Resend infrastructure without assuming registration, sender appropriateness or configuration. Environment-based credentials only; never expose secrets. Support admin templates, shop name, durable outbox, event idempotency, callbacks, delivery state/history, signature validation against correct public URL, request rate/size limits, logging and failure handling. One controlled retry for confirmed temporary failure; reconcile uncertain outcome before retry. Keep link creation, sent, delivered and decision distinct. Management morning summaries and staff escalation follow separate controls.

Inbound: match reliably to recipient/customer, business module and conversation/RO; ambiguous matches into authorized Unmatched Messages queue. Apply verified STOP/START/HELP behavior and consent policy first; START is not universal consent. Deduplicate MessageSid, validate signatures and callbacks (including retries/out-of-order), protect existing Collections and use dedicated sender or verified routing if shared routing cannot be safe. No records written into Collections.

Prepare, do not apply, scoped exposure plan for reviewed necessary customer portal and provider webhook endpoints via verified deployment mechanism (e.g. Tailscale Funnel or Caddy). Token expiry/revocation, privacy, request limits, webhook auth and no exposed internal administration. No actual network exposure or real external delivery without separate authorization.

## 9. Build order and readiness

See [PLAN.md](PLAN.md) for Step 0, M1–M6. See [ACCEPTANCE-CRITERIA.md](ACCEPTANCE-CRITERIA.md) for end-to-end, isolated synthetic, regression, security, mobile/desktop and realistic 200+ order/~2s target verification. Record exact passed/failed/not-run evidence and checkpoint revisions in [VERIFICATION-REPORT.md](VERIFICATION-REPORT.md). Independent review of relevant implementation is required. Final report: features completed, architectural decisions, Classic preservation, data changes, controls, communications status, test and visual evidence, measured performance, commits, limitations, risks, management decisions, prototype review instructions and release/rollback requirements.

Do not push, merge or deploy until separately authorized. Distinguish built, tested, verified, committed, pushed, merged, deployed and activated. All-staff access starts at the approved first operational release, with communications allowed when independently verified and authorized.

## 10. Out of scope

No Classic redesign/retirement, competing repair lifecycle or financial ledger, post-shop inventory expansion, new NHTSA/repair-intelligence catalog, new profitability and detailed cost intelligence, replacement of Daily Priorities, parts systems or Collections communications. Existing capabilities may be linked/reused. No automatic adoption decision.
