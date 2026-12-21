# Collections: independent servicing parallel verification

The staff workspace uses Collections terminology. Imported data, local servicing calculations and the authoritative financial record are deliberately distinct until cutover is approved. Existing import profile IDs, original source files, stored transaction references and retained PDFs remain intact. New internal documents use the current renderer revision.

## Prepare an isolated test environment

On Windows, disable PowerShell startup telemetry before starting the test shell. Microsoft documents that the environment variable must be set **before** PowerShell starts. In your own terminal, set the user preference with `[Environment]::SetEnvironmentVariable('POWERSHELL_TELEMETRY_OPTOUT','1','User')`, fully restart the managed runtime, and confirm `$env:POWERSHELL_TELEMETRY_OPTOUT` is `1`. Do not transmit project metadata to diagnose telemetry. The runner refuses to start on Windows without the inherited opt-out and passes telemetry opt-outs through to child processes. This does not certify the absence of all external requests; stop if an unexpected request is detected.

Do not use a dealership's real accounts or the default application database for this exercise. Prepare a dedicated loopback PostgreSQL database named, for example, `dispatch_collections_test`, with repository migrations applied and synthetic fixtures only. The existing fixture script (`scripts/collections-e2e-fixture.ts`) creates a manager and collector, fake account records and test sessions; follow its isolation guard and keep the fixture session file private. Use separate private test document storage. Do not copy production secrets or customer data.

In a separate terminal set `COLLECTIONS_TEST_DATABASE_URL` to that database's PostgreSQL URL without pasting it into chat or committing it. Then run:

```powershell
node scripts/run-collections-parallel-test.mjs test
```

The runner refuses the default database URL, non-loopback URLs, database names not explicitly marked for Collections testing, and connection URL query overrides other than `schema=public`. It sets messaging to `DRY_RUN`, providers to `TEST`, AI to `OFF`, authentication email to console-only, and document storage to a dedicated temporary local directory only for the child process. Integration tests use a single worker to avoid overwhelming the fixture database with concurrent connections. They create their own synthetic organizations and explicitly exercise role and mode configurations. The runner does not apply migrations or grant access.

For a browser walkthrough of the prepared fixture, set `COLLECTIONS_PILOT_USER_IDS` to the designated *synthetic* collector's ID, and optionally `COLLECTIONS_TEST_PORT` to a free non-production port. Then run:

```powershell
node scripts/run-collections-parallel-test.mjs serve
```

The default URL is `http://127.0.0.1:3001/collections/servicing`. The server is bound to loopback and uses the explicitly selected fixture connection. Use its own terminal to stop it. No settings in the normal `.env` are changed. External integration adapters remain simulated and live messaging/financial authority locks remain in force. Do not open phone dialers or external portals to exercise real-world actions.

To create fresh synthetic manager/collector sessions using the same isolated settings, run `node scripts/run-collections-parallel-test.mjs fixture`. The fixture JSON includes the synthetic collector ID; keep the session tokens private. `COLLECTIONS_BROWSER_FIXTURE_PATH` may designate a separate private file for this run. For automated browser verification, set `RUN_COLLECTIONS_BROWSER=1`, `PLAYWRIGHT_SKIP_WEB_SERVER=1`, and `PLAYWRIGHT_BASE_URL=http://127.0.0.1:<COLLECTIONS_TEST_PORT>` (choose a non-default free port), then run `node node_modules/@playwright/test/cli.js test src/tests/e2e/collections.spec.ts`. The suite refuses the normal app port and blocks browser page requests to other origins. Do not download a browser or continue if unexpected external telemetry is detected.

## Manager and collector walkthrough

| Tool / screen | Exercise on synthetic data | Required evidence |
| --- | --- | --- |
| Accounts / Queue | Claim eligible assignment, filter, open record, log contact, add promise and follow-up | Fresh read shows saved activity; another collector cannot claim an assigned or held account |
| Servicing / Needs contract | Open account missing contract, enter signed synthetic terms, reopen | Correct recorded schedule; role denial for collector; no invented opening balance |
| Ledger | Record a synthetic observed payment, approved fee, correction/reversal, approved schedule revision | Exact entries and allocations; retry produces no duplicate; rejected changes do not persist |
| Documents | Preview contract-backed reports, save internal PDF, reopen same file; review a missing schedule | No contract/schedule means correct guidance; missing policy does not become permission to issue a customer notice |
| Company templates / Requests & delivery | Draft, review, generate internal version, rehearse request and signature | Permissions, version and file retention; no live customer delivery or credentials |
| Open signed contract | Create standalone synthetic contract, record payment evidence, review daily close | Standalone totals remain separate from imported accounts; no double posting on attachment |
| Reconciliation / Accounting / Settlement | Match or explain difference, review close and draft journal, test return/duplicate | Source references and immutable audit entries; no GL posting or money movement |
| Insurance / Recovery / Disputes | Record synthetic evidence, requests, approvals and restrictions | Holds block prohibited actions; approval doesn't trigger live device or repossession activity |
| Integrations / Test outbox | Prepare, approve and run synthetic provider fixtures; rehearse payment callbacks | Mode is TEST or DRY_RUN; capture/reject/duplicate callbacks do not move funds |
| Portal readiness | Rehearse synthetic credential lifecycle | No issued live credential or exposed customer portal |
| Portfolio / Dashboard / Cutover readiness | Reconcile figures, drill into their population, compare snapshots, review cutover packet | Imported and local populations remain separate; no fabricated history or implicit cutover |

Treat each item as unverified until the actor, action, saved result and denied/retry path have been observed. Unit tests are not proof of database persistence or browser usability. A manager's ability to review a document is not authorization to deliver it.

## Before independent live operation

Complete verified contract migration/opening evidence, account-level reconciliation, a ledger-driven operating portfolio including independently opened accounts, financial statement and accounting close verification, customer communication/provider acceptance, legal template review, and role-based browser walkthroughs. Make production activation a separate decision with rollback and reconciliation procedures. Do not toggle the authoritative-record lock to bypass this work.

## Verification record — December 21, 2026

Branch `codex/general-next-refinement`, base `9b977805`, including uncommitted Collections refinements. Startup telemetry opt-out was inherited by the managed runtime; no further unsolicited telemetry request was observed during this run.

- Isolated PostgreSQL: 230 migrations previously applied; 111 unit/integration files and 671 tests passed, with no skips, after correcting the fixture and shared board-day race.
- TypeScript compiler and targeted ESLint passed. Schema validation passed, but Prisma client regeneration was blocked on both attempts by an exclusive Windows query-engine file lock. A successful compiler run against the existing generated client is not proof of a fresh generation.
- Synthetic authenticated HTTP checks passed for the manager landing, servicing and document-library pages; collector queue and permission denial; signed-out API denial; locked inbound SMS callback (404); account-summary preview, PDF generation, idempotent retry, and authenticated PDF retrieval.
- Playwright was attempted against the isolated server. Installed Edge exited during initialization (Crashpad named-pipe failure), before loading any page; the other three serial tests did not run. HTTP checks do not certify browser layout or interaction. Repeat the full browser sequence on a supported runtime.
- The isolated server and database were stopped. No production database, external providers, or actual customer messages/payments were used. No commit or production activation was performed.

### Follow-up: fresh generator and in-app visual review

- Fresh Prisma 6.19.3 generation succeeded (56.52s) from a copy of the current schema with only the generator output changed, into an ignored isolated directory. Windows engine binary and generated TypeScript declarations were produced. The normal installed client still has an exclusive Windows engine-file lock after the test server stopped; this does not certify normal in-place regeneration.
- Signed in through the actual browser using a synthetic manager in the isolated database; observed 30 sample accounts, parallel-testing status, source-neutral imported-data labels, separate servicing ledger, and required contract/review gates.
- Checked 15 manager workspace routes, account overview and eight account sections, and the account forms library at 1366px and 390px CSS viewport widths. The settlement screen initially had 402px of mobile page overflow. Scoped the fieldsets' minimum inline size to zero and verified zero overflow at both widths after reload. All other checked Collections roots had zero horizontal overflow. Added forecast and settlement to the automated browser regression list.
- Expanded queue filters visually at desktop and mobile widths; mobile control bounds remained inside the page. A browser-control timeout occurred while selecting an aging value after opening the filters; the selection/apply path was not certified by this manual walkthrough. A queue hydration warning appeared when opening native details during loading; full automated page-error/axe runs remain pending on a working Playwright runtime.
- Selected Account summary in the document library, previewed the internal-only report, and generated a saved PDF in the synthetic account. The browser showed the saved PDF link; previously verified HTTP retrieval remained the independent retrieval evidence. Customer-facing issuance remained locked.
- The isolated database and test server were stopped; no production data, real payments, provider execution or live messages were used. No commit or deployment performed.
- The fresh isolated client also successfully executed a database count query against the synthetic fixture (exactly 30 accounts). PostgreSQL was stopped again after the read-only check.
- After VS Code was closed, the Windows engine lock cleared and the normal `node scripts/prepare-prisma-client.mjs` completed successfully: Prisma schema validation passed; Prisma Client 6.19.3 generated in 57.05 seconds into the installed repository client. Targeted ESLint and a full TypeScript compiler check had passed after the scoped settlement fix.
- Post-generation verification: the newly installed `@prisma/client` queried exactly 30 synthetic accounts and PostgreSQL was stopped. The full `tsc --noEmit --incremental false` run after successful in-place generation exited 0.
