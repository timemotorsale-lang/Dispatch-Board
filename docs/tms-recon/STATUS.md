# TMS Recon status

**As of 2026-12-26:** Step 0 baseline stabilized and verified. No live database changes, real outbound SMS/email, production configuration or deployment undertaken for TMS Recon.

| Work | Status |
|---|---|
| Official specification v1.0 | Established |
| Target branch | Created from main at 892aca980ce697679040b8a961fa3094832b7c4f |
| Step 0 audit and test baseline | Verified on isolated local baseline; default Turbopack build blocked by sandbox, Webpack passed |
| M1 Board foundation | Verified local read-only prototype |
| M2 Interactive operations | Verified locally |
| M3 Operational intelligence | Integrated; focused browser/unit gates passed; remaining acceptance gaps |
| M4 Approvals and communication | In progress: exact-token security, exception queues, independent policy foundation |
| M5 Performance | Independent open-aging snapshot and drilldown foundation; full historical metrics pending |
| M6 Hardening and verification | Not started |
| Production deployment / operational activation | Not authorized / not started |

Next action: close remaining M3 acceptance gaps and finish M4 durable alerts/communications, then M5 and M6. Read PLAN.md, STATUS.md, CHANGELOG.md and VERIFICATION-REPORT.md when resuming.

## Checkpoint log

For each checkpoint record milestone, date, exact commit, files changed, test command/results, visual evidence, decisions, blockers and next task. Step 0 local checkpoint: `f6d0c787`.

## 2026-12-26 — Step 0 in progress
- Management authorized continuous implementation M1–M6 and local checkpoints only.
- Clean independent clone and feature branch created; original dirty checkout preserved.
- Historical architecture checked; independent reviewer identified read-scope, stage/exit semantics, milestone model, polling and flag discrepancies. See PLAN.md.
- Dependency installation passed using supported install-links option; regression baseline still pending. M1–M6 not yet started.
- Classic Playwright retry launched bundled Chromium successfully, but both existing tests failed. No app code changes; the required Classic preservation gate is unresolved. Do not begin M1 or mark Step 0 complete.

## 2026-12-26 - Management-approved baseline correction
- D19 authorizes narrow fee and stale presentation assertion stabilization, then M1-M6 without routine approvals.
- TypeScript passed; printed fee unit tests passed, first two original E2E failure points cleared. Subsequent stale Shop & Recon selector was traced to intentional Classic redesign and updated without weakening canonical safety assertions. Independent review passed. Full regression and fresh browser retry remain in progress; no M1 changes yet.
- Latest baseline: stale browser draft overwrites a newly supplied concern (separate Classic defect); D20 approval pending. Unified parts reservation test now waits for reflected UI state and exact return navigation. Scoped lint passes. Default local build blocked by sandbox junction permission; portable webpack fallback and full Vitest running. Step 0 remains incomplete; M1-M6 not started.

## 2026-12-26 - D20 approved and implemented
- Context-aware intake draft restoration rejects incompatible prior requests before merging any fields. Incoming concern is preserved; same-request edited drafts still recover, legacy explicit concerns require exact match, normal blank-entry recovery remains unchanged. Route context key prevents reuse of prior form state on same-page navigation. No saved orders, consent, or server transition policies modified.
- Full baseline: 8049 tests passed, 297 skipped; Webpack production build succeeded (538 static pages), default Turbopack blocked by Windows sandbox junction permissions. D20 focused tests 7/7 and TypeScript passed. Unified repair-workbench browser scenario passed, including persisted inventory-stage, parts reservation and assignment guards.
- Customer browser scenario passed deterministic stale-draft rejection and existing-order non-replacement, then a later technician-note submission hit the existing 409 stale-version guard. Independent review found prior test did not await persisted instructions; test now explicitly waits for successful save response and edit button before reading canonical version, then verifies note idempotency. Latest run with synchronization in progress. Step 0 remains open until that check passes.
- Step 0 gate closed: final customer check-in browser run passed (59.8s / 1.0m) on disposable schema `dispatch_board_e2e_tms_recon_stabilization5`, including deterministic draft rejection, original RO unchanged, technician update idempotency and findings. Unified browser run passed earlier (18.1s). Typecheck and scoped lint exit 0. Full baseline 8049 passed / 297 skipped and Webpack build passed before narrowly approved D20 fix; focused D20 verification complete. Default Turbopack blocked by sandbox; check exact production build in CI before release. Proceed M1.

## M1 in progress — 2026-12-26
- Step 0 committed locally as f6d0c787 on feature/tms-recon-board following D20 approval. Original checkout unchanged. M1 read-only board/TV routes, compact seven-column/four-lane UI, server-scoped projection and independent navigation implemented in working tree; separate synthetic LIVE browser verification underway. No M1 checkpoint until its required gates pass; M2-M6 pending.
- M1 gate closed: consolidated 98/98 unit tests, scoped ESLint, integrated TypeScript (8192 MiB heap), final hardened LIVE Playwright (15.6s scenario / 16.5s total) and final OFF Playwright (16.8s scenario / 19.1s total). Verified desktop, mobile and TV; independent review addressed permission constraints and relation scope. Existing Classic actions available. No new stage writes. Full production build/realistic performance reserved for M6 and release CI; no deploy.

## M2 in progress — 2026-12-26
- M1 local checkpoint: 70b57864. M2 scoped search/filter/My Work query and canonical transition action planned and implementation started; not verified, no M2 commit. No production release, data or communications activity.

- M2 focused 37/37 tests, integrated TypeScript, scoped lint; synthetic LIVE 17.7s / 18.7s after visual list refinement, OFF 2.0s / 3.2s. Desktop and mobile captures inspected. Exact Classic round-trip, intake link context, canonical advance and repeat idempotency verified. Full parts lifecycle and all-role acceptance remain M6. M3 read-only preparation complete; no M3 migration applied.

- Independent review: no mutation security/canonical blocker. Vehicle 360 client reads the return query directly; board preserves filters/page/view. Exact intra-page scroll and collapsed lane state are not persisted; retain as M6 UX polish and do not claim exact scroll restoration. M2 verified checkpoint ready.

## M3 in progress - 2026-12-26
- M2 local commit e48508df. Additive schema/migration for Track, Milestone, Settings validated and generated Prisma client. Applied one migration to disposable M2 visual schema only; no production or unrelated DB changes.
- Pure classification, milestone, clock, priority, capacity/dispatcher, and settings rules implemented; combined 91/91 focused tests passed including M2 regressions. One whole-project TypeScript inference error corrected; integrated TypeScript rerun exit 0 before final settings validation polishing and overlay service work. Latest focused 91/91 and scoped ESLint exit 0. Final integrated M3 rerun required after wiring. Settings service/UI work in progress; not release-ready or linked until behavior is integrated and verified. No M3 checkpoint commit, no M4-M6 implementation. Next: finish server-authoritative classification/reconciliation, milestone commands, projection and settings/capacity wiring, synthetic interoperability gates.
- Initial transactional inventory track assessment service added: authoritative diagnosis/estimate/authorization/parts/vendor references, explicit staff attestations and audit command. Not exposed to UI; no integrated verification or auto-reconciliation yet. Keep uncommitted until complete.
## M3/M4 implementation continuation - 2026-12-26
- M3: authoritative evidence-bound track assessment, stale detection, audited automatic Rapid-to-Full escalation on verified cost/parts triggers, location settings, typed Cosmetic/Detail milestones, transaction-bound QC acknowledgment, explicit Classic exit reconciliation, clocks/priority, reserved/sold priority, actual acquisition-to-frontline evidence, scoped attendance/capacity/fallback, and expiring advisory priority overrides integrated. Existing repair records remain canonical. 15-minute scheduled reconciliation added; the production scheduler was not exercised. Ambiguous historical exits are not marked skipped. Automatic escalation does not authorize spend or alter canonical stages.
- M3 browser verification on fresh disposable PostgreSQL schema: final priority/track/milestone scenario 1/1 passed (11.8s); includes stale estimate and explicit Classic handoff tests, audited escalation and no canonical stage mutation. Corrected duplicate React keys and suppressed polling during expanded editing forms. M1 fresh LIVE browser and M2 LIVE regressions passed earlier. Local screenshots retained under tmp/tms-recon-m3-visual7. No production data, configuration or sends.
- M3 remaining: auditable dispatcher assignment lifecycle, remaining labor/job-fit and blocker responsibility/duration coverage; complete settings browser and all-role / Classic QC/parts interoperability and scheduled-worker verification. No checkpoint commit claimed for M3.
- M4: exact customer portal approval token binding (only requests for the precise grant are exposed; generic portal grant cannot authorize another request for same customer/vehicle). Existing service-billing staging integration verified exact request, partial approval, rejection of wrong grant and replay; unit integrity also passed. Board exception queues and canonical approval link show current revision, no duplicate approval action. Separate Recon OFF/DRY_RUN/LIVE evaluation defaults OFF, preserves Collections controls, rejects stale event/revision, unverified recipient, consent, outside hours, daily duplicate and uncertain provider outcomes. Not wired to durable provider or inbound worker; no messages sent.
- M4 remaining: durable deduplicated alerts and acknowledgment/resolution, approval-cycle routing/escalations, verified second-QC failure alert, durable communications outbox with signed inbound/unmatched routing/provider simulation and integration verification. M5 full performance and M6 release-hardening remain unfinished. Continue without routine review pauses, but do not mark gates passed or push/merge/deploy until approved.
### Follow-up 2026-12-26
- M3 settings browser saved the same values through the real manager form; original database was not used. Local test run initially hit the disposable PostgreSQL 20-client limit; dedicated preview restarted with connection_limit=3, test worker with connection_limit=1. Full scenario passed again 30.7s (32.9s total). Scoped lint/TypeScript passed. Added guide-based remaining minutes from validated labor clocks; unfinished overruns, missing clocks and contradictory evidence explicitly unknown. Settings display now accepts dollars and a Central-time clock instead of raw cents/minutes. Synthetic cron endpoint rejects unauthenticated request (401), accepts authorized call and repeat (200, no failures); already reconciled fixtures yielded zero new actions. Actual production scheduler cadence remains unverified.
- M5 independent read-only foundation started while M3/M4 acceptance gates remain open: open RO aging in exact Central calendar-day bands (same day, 1–2, 3–5, 6–10, 11–15, 16–30, >30, unknown); full authorized population before pagination, not historical cohort or vehicle count. Click bars drill into the matching scoped list; TV omitted. Unit verification including boundary, unknown and count reconciliation: 171/171 across 16 focused files. No M5 completion claimed. Remaining historical T2L by track, cycle/quality/productivity metrics, data coverage and drilldown reconciliation not complete.
- Expanded final isolated browser run passed 16.5s, including M5 age-bar drilldown and dollar/time settings. Final integrated TypeScript/scoped lint passed after aging. M5 remains a partial foundation, not a milestone pass.
