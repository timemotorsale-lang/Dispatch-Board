# TMS Recon verification report

**Status:** Step 0 audit and baseline setup in progress, 2026-12-26. No application tests are claimed as passed.

## Evidence register

| Required check | Result | Evidence |
|---|---|---|
| Step 0 repository and architecture audit | In progress | Clean clone and independent source review; details in PLAN.md |
| Existing automated baseline | Not run | — |
| Unit / integration | Not run | — |
| Playwright A–F | Not run | — |
| Classic regression and interoperability | Not run | — |
| Lint / typecheck / build / dependency security | Not run | — |
| Isolated migration / recovery | Not run | — |
| Authenticated desktop and mobile visual review | Not run | — |
| Independent implementation review | Not run | — |
| 200+ synthetic order performance | Not run | — |
| Provider simulation and real integration readiness | Not run | — |
| Production deployment and health | Not run / not authorized | — |

## Per-check evidence template

Milestone; acceptance IDs; commit; environment (no secrets); fixture IDs/count; command; timestamp; pass/fail/not-run; actual exit/status; findings; review artifacts; limitation; remediation; retest evidence. For visual review also record route, role, viewport, actions and observed state. For performance record dataset, hardware, pagination, query count, run count and measured latency. Do not include private customer data.

## Release and rollback checklist (pending)

Verify clean approved revision and required CI; obtain merge/deploy authority; verify secure backup and migration recovery; preserve prior deployable image/configuration; confirm health and deployed revision; check Classic and TMS Recon authorized access; validate no unauthorized messages and existing Collections safeguards; activate all authorized staff only after approved operational release. Enable channel-specific external messaging only after separately verified integration and authorized activation. Roll back using verified runbook or disable the new workspace independently; do not erase audit history or assume reverting an image reverses a migration.

Final report must distinguish built, tested, verified, committed, pushed, merged, deployed and activated, and list remaining risks, decisions, limitations and review instructions.

### Step 0 command evidence
- Clean clone and branch: PASS; original checkout not modified. No production connections.
- Dependency install with npm install-links: PASS (518 packages); initial offline and symlink attempts failed, no lockfile changes.
- Prisma generate and schema validate: PASS.
- Local synthetic PostgreSQL 18 database, 127.0.0.1:55617: PASS. Initial background server was terminated on command exit; restarted in foreground and psql confirmed isolated tms_recon_test database.
- Existing migration deploy: PASS (234 migrations, no production DB).
- npm run lint: PASS exit 0 (nonfatal tooling diagnostic).
- npm run typecheck: FAIL before tsc; Windows locked query engine during prepare-prisma-client regeneration twice. Retry serially after test processes release file.
- npm test -- --maxWorkers=2: IN PROGRESS against public schema of synthetic database.
- Focused Classic E2E baseline: FAIL. First Edge launch closed, retry with PLAYWRIGHT_BROWSER_CHANNEL=bundled and verified installed PLAYWRIGHT_BROWSERS_PATH launched and executed both specs. Both failed in unchanged Classic: customer-repair-check-in.spec.ts:99 expected saved diagnostic fee status $125.07 (field blank and no status); unified-repair-workbench.spec.ts:116 expected Final QC stage tool hidden after clicking to close; tool remained visible. Existing error-context artifacts in test-results. Separate synthetic schema/port; no external messaging.
- Production build and remaining full browser baseline: NOT RUN. M1–M6 not yet started.

Independent failure triage: `inventory-planning-review.tsx` (stage fallback and same-stage click handling around lines 482, 506-519) shows the existing detail body does not collapse on re-click. Fixing that requires a Classic UI behavior correction. `customer-repair-authorization.tsx` stores fee in component state, print opens another page; no direct reset found in the source. Observed blank field prevented submission; exact trigger needs isolated trace/reproduction and may relate to remount/refresh. Do not alter the tests, bypass signed authorization, hide errors, or change Classic on this feature branch without explicit management authorization. Recommend correcting the verified baseline separately, then carrying the clean corrected base into TMS Recon. No checkpoint commit has been made.

Additional provenance: `57b0d47d` (Improve stage review and add Rapid Shop Repair) deliberately replaced the toggle-to-null with the always-visible stage view. The unmodified older E2E still asserts collapse. Management should choose between restoring collapse or retaining the current Classic presentation and separately correcting the obsolete interaction assertion while preserving all QC gates. This is not permission to modify Classic or its tests.

### 2026-12-26 - Authorized baseline stabilization in progress
- Narrow management authorization D19 received. The only Classic application behavior change is preserving a valid printed diagnostic fee in the same browser tab for the same RO/version for up to one hour; no consent, signature, customer identity, or authorization is restored. Scoped draft tests 3/3 pass; independent review confirmed guards unchanged.
- Inventory stage test now verifies the intentionally always-open selected stage, future QC review is non-mutating, and approved transport advances the persisted canonical stage. Both E2E tests also now exercise the intentionally redesigned Shop & Recon Details stage review (16 options), not the retired navigation buttons (b386d7e1); no future-stage finalization and database stage/version unchanged. Exact return paths checked. Independent review passed; browser confirmation pending.
- Serial Prisma generation and direct TypeScript check passed (exit 0). Second isolated browser run reached the obsolete Shop & Recon selectors after passing the original two failures. A fresh isolated schema was migrated and seeded for the subsequent retry; no production database used.
- Full Vitest retry identified two failures from glob-special characters in the Windows sandbox temp path; unchanged targeted test passed 3/3 with neutral process-local TEMP/TMP/TMPDIR. Full run restarted with neutral temp directory. Build, full regression and browser retry not yet complete. Do not treat Step 0 as passed.
- Third isolated browser attempt: both original failure points and the updated Shop stage review passed. Subsequent failures: customer-check-in line 301, stale local draft replaced explicit incoming new concern (existing RO unchanged); unified line 180, clicked return during asynchronous reservation refresh (DB confirmed 1/1 but browser snapshot remained on old 0/1 parts ledger). Unified test now waits for the success notice, 1/1 UI, enabled control and exact return URL before existing assignment/reload checks; no app changes. Customer stale-draft fix requires additional scope decision D20; not implemented. Full suite and production build continue independently.
- Scoped ESLint over all five changed Classic source/test files passed (exit 0). Default Turbopack production build failed due Windows sandbox denial creating a node_modules junction (tesseract.js; OS error 5). Retrying supported Next.js webpack production build locally, no dependency/validation change. Full Vitest remains running with neutral temp path. No commit or M1 work authorized until mandatory baseline gate is resolved.
- Full neutral-temp Vitest baseline completed: 1356 files passed, 101 skipped; 8049 tests passed, 297 skipped, no failures (362.85s). Webpack production build completed: compiled successfully, TypeScript passed, 538/538 static pages generated. Default Turbopack still not verified due sandbox junction restriction. These results preceded D20 fix. D20 approved; fix and targeted verification now underway.
- D20 implemented in service-intake-draft.ts, service-intake-workspace.tsx and the repair-orders route context key. Independent review passed; focus tests 7/7, lint/typecheck passed. Unified browser spec passed (1.4m combined run, unified 18.1s). Customer spec reached later technician update after passing original fee, intake and canonical no-replacement checks. Deterministic seeded prior draft with rejection notice verified in subsequent browser attempt. Stale-version response confirmed, and final test synchronization waits for 201 instructions response before using persisted version; final fresh-schema rerun underway. No server transition rule weakened.
- Final customer browser test: PASS, 1/1 (59.8s); exact committed-revision update and duplicate update verified. Both required Classic browser specs now pass independently using isolated disposable schemas. Final D20 TypeScript and lint exit 0. Step 0 baseline gate satisfied locally; no deployment or live data. Production-default Turbopack remains environment-blocked; Webpack production build proved alternate compile/types/static generation and mandatory exact release CI remains pending.

## M1 verification in progress — 2026-12-26
- 84 navigation-related unit assertions passed across 7 files; 13 scoped read/projection unit assertions passed, including 220 projected orders, seven-stage-column mapping, recent verified exits, scoped grants, financial grant constraints, TV redaction, and DST clocks. Scoped ESLint passed. Integrated TypeScript passed with an 8192 MiB heap; initial default 4 GiB heap exhausted. No validation rules disabled.
- Isolated development PostgreSQL schema dispatch_board_e2e_tms_recon_m1live: 234 migrations and synthetic seed passed. First browser retry corrected label capitalization; second reached Classic navigation but first compile exceeded 5 seconds; extended only the cold-start timeout. LIVE browser run passed (27.6s scenario, 32.3s run), with desktop/mobile/TV screenshots inspected, scoped cards, distinct ROs on one vehicle, authorized and denied users, no PII/billing in TV HTML, unchanged repair data and Classic round-trip. Final OFF run passed (16.8s scenario, 19.1s run); streamed notFound can return 200, verified denial UI and no board content, TV unavailable and Classic accessible.
- Independent review identified constrained REPAIR_ORDER_VIEW grants and cross-store service-visit relation leakage; hardening and re-verification required before M1 gate. No actual production data or messaging involved. Full exact production build and realistic 200+ persisted-order latency remain pending.
- Final authorization hardening: explicit constrained grants fail closed by applicable store, serviceVisit scope checked, optional relationships protected, billing amount constraints enforced. Consolidated 98/98 tests across 9 files passed (1.76s), all scoped lint passed, integrated final TypeScript exit 0. Hardened LIVE browser passed 15.6s (16.5s total), after final OFF pass. Visual evidence recorded under Playwright test-results. Dev webpack compiled both board routes and Classic round trip. Production build and representative persisted dataset performance remain M6/CI gates. Independent review no remaining M1 blockers.

## M2 verification - 2026-12-26
- 37/37 focused unit assertions (projection, scoped read, transition) passed; scoped ESLint and integrated project TypeScript exit 0 (8192 MiB heap).
- Isolated PostgreSQL 18 with 234 migrations and synthetic seed. Initial fixture violated the existing ServiceVisit customer check, fixed fixture without changing schema. LIVE browser scenario final pass (17.7s, total 18.7s), OFF command refusal (2.0s, total 3.2s). Search beyond first page, full/partial VIN, 2019 Honda Pilot, stock, customer, filters, totals, mechanic My Work and denied store; exact Classic round-trip and both contextual intake link targets; invalid drag/skip, stale 409, denied 404, missing evidence 409; canonical diagnosis advance and exact duplicate replay produce one stage event. All isolated data, no real sends. 324 scoped synthetic records in final repeated LIVE fixture, not a controlled latency benchmark.
- Inspected 5 desktop/mobile viewport screenshots (test-results/tms-recon-board-m2-M2-full-28c53-cal-keyboard-mobile-actions-chromium; retained copies C:/workspace/tms-recon-m2-visual). Corrected list view to fill available width and hide empty cells; reran LIVE successfully. Existing staff workday prompt handled through authorized workday helper, not bypassed. Full Classic interoperability across parts/roles, production build and exact representative latency remain M6.
