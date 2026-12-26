# Master specification compliance and final acceptance audit

Date: 2026-12-26. Actual working branch: feature/tms-recon-board; baseline 8415b994. The master specification names the design-parent branch codex/vehicle-repair-refinement; this audit does not change that approved design. All changes are local, not an adoption or release decision.

## Benchmark and outcome

Official Tekmetric support guide, [RO Labels and Workflow Statuses](https://support.tekmetric.com/hc/en-us/articles/360039292193-RO-Labels-and-Workflow-Statuses), documents color-coded labels, status-dependent quick actions and some automatic column changes based on repair state. This is public documentation, not an observed proprietary demo; edition, gesture implementation and permission behavior are not established. Existing PLAN records Rapid Recon and Shopmonkey public workflow references. TMS adaptation: semantic full-card backgrounds with status text; one next-step action, eligible target guidance, and authoritative state-dependent movement. No proprietary interface or assets copied. Success requires the same RO and one canonical stage event after refresh, not simply visual repositioning.

## Milestone-by-milestone comparison

| Milestone | Evidenced scope from prior checkpoints | Gap / acceptance decision |
|---|---|---|
| Step 0 | Baseline audit, corrected Classic intake and regression, historical discrepancies and feature boundaries | Exact release revision CI and deployed revision must be checked at release; prior green results not proof of new revision. |
| M1 | Independent projection, seven columns/four lanes, scoped counts, one card per RO, legacy/reopen, TV and OFF gates | Full-card colors, including gray/purple, were only partial; this slice implements six semantic tones and a text legend. |
| M2 | Search, filtering, My Work, pagination, board/list, linked Classic workflows, keyboard advance and forbidden-drop tests | Earlier positive transition used keyboard, not drag. This slice requires actual drop, confirmation, persisted result and invalid drop. Saved views, explicit scroll restoration and dedicated My Work start/update/done/flag/photo shortcuts remain partial; existing canonical links are not counted as all five shortcuts. |
| M3 | Classification, parallel milestones, audit history, evidence-bound blockers/clocks, priority, settings, dispatcher and staffing | Combined complex partial/revised approval, sublet, parts return, QC failure/rework journey needs continuous end-to-end acceptance. |
| M4 | Independent controls, approvals, internal alerts, consent, simulated delivery, signed callbacks, grouping and staff-summary dry-run, injected provider tests | Actual live publisher, secure approval-link transport, real staff routing and reviewed public ingress require separately approved provider integration; no external delivery or ingress enabled. |
| M5 | Populated metrics, labor evidence and drilldowns, promise revisions, data coverage choices | Broader historical cohorts/drilldown reconciliation and exact-revision regression remain release checks. |
| M6 | Prior corrected-temp 8308 passed/303 skipped; prior local Webpack build 553 pages, 443 ROs warm dev median 1877ms, six role matrix plus Lot/Detail, disposable migrations | Prior evidence only. This change needs actual four-way visual, successful/unsuccessful moves, independent diff review, exact test/build evidence. Production-mode realistic concurrency, backup/recovery rehearsal, complete complex E2E and release CI are not closed. |

## Interaction contract / acceptance

- Card tone is derived, never persisted as a second workflow state. Verified exit green, critical/QC/red aging red, ordinary waiting or amber aging amber, vendor-only/specialty purple, pending/unclassified gray, otherwise blue. Status always has text; critical evidence outranks vendor.
- A versioned, authorized card with an exact next stage may request a transition within its lane. Highlight only the projected destination; this is not a readiness guarantee. No free lane assignment, stage skipping or drag action in TV/list. Old records without canonical lifecycle use Classic.
- Drag and accessible Advance current step use the same confirmation and server command. Do not optimistically move the card. Refusal must preserve current state and provide resolution. Uncertain response keeps the same idempotency key. Pause automatic refresh during drag/confirmation.
- Test authorized diagnosis -> findings via real drop, cancel via keyboard alternative, forbidden destination, missing evidence, stale request, denied store, refresh and one exact event/replay. Inspect desktop/mobile light/dark evidence and confirm Classic interoperability.
- Do not treat an incomplete gate or a previous checkpoint as current acceptance. See VERIFICATION-REPORT for observed results; no push/merge/deploy or commit before explicit approval.

## Verified local slice

50 focused tests, both M2 browser tests (search and Classic round trip; real drag, refusal, persistence, replay), and four active-card appearance/viewport captures passed. Dark-theme safety rails were the verified cause of missing dark card backgrounds; local scoped fix and computed-color test passed. See VERIFICATION-REPORT.md for exact results. The full matrix is not a completed release acceptance certificate.
