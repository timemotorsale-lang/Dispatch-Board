# Enterprise data migration and reconciliation

## Operating model

Migration is an evidence-controlled activity, not automatic ownership transfer.
The migration center at `/administration/data-migration` is the shared entry
point for authorized Collections and CRM import managers. It reads existing
authoritative import runs and CRM batch audit events; it does not duplicate
operational records. Each domain independently verifies the actor's company
scope and permission. An empty authorized domain still exposes its import tool.

| Data class | Destination | Authority |
| --- | --- | --- |
| Active Accounts | Collections reported snapshot | Explicit preview and confirmation; financial snapshot only |
| Customer/vehicle account detail | Supplementary archive | Verified account evidence; historical records remain separate; no balance or aging changes |
| Printed All Customers workbook | CRM | Validated contact identities; existing and conflicting identities are not overwritten |
| CRM-to-Collections matching | Canonical Customer link | Manager verifies evidence and confirms a scoped link; no finance or contact-consent changes |
| Contract/payment/note exports | Existing migration readiness worksheet | Evidence comparison and explicit review; no automatic boarding or cutover |
| Servicing ledger | Existing contract boarding, payment history and reconciliation tools | Independent approvals and authority controls |

The active financial import retains its stable source account identifier. The
supplementary importer uses corroborated source deal/stock/signer evidence,
not a name-only match. A CRM identity link is not a contract, payment receipt,
payment authorization or permission to contact. Canonical contact consent,
financial evidence and ledger state remain independent.
Direct customer linking from the legacy account action is rejected; the account
workspace directs managers to the evidence-based review. Automatic relinking of
an existing relationship is not enabled.

## Receipt semantics

Import attempts retain their original state. A failure is rendered as recovered
only if an authorized, same-company committed receipt contains the exact same
SHA-256 file hash. Filename, row count, and date alone are not evidence. The
original failed attempt stays available for audit. Counts are explicitly
nullable when unavailable; reported balances are not shown for nonfinancial
imports. The center displays recent runs, not a complete lifetime aggregate.

## Verification and rollout gates

1. Preview and validate in the correct destination before confirmation.
2. Confirm record counts, duplicates, exceptions, and source reconciliation.
3. Review identity conflicts and verify identity links with independent evidence.
4. Compare contract terms, payment transactions, balances and source history
   against the existing internal ledger using the existing migration worksheets.
5. Resolve exceptions; run isolated integration tests and independently review
   the cutover packet before changing operational authority.

Never use a production database as a test fixture. No automatic financial
cutover, external delivery, collections action, or duplicate merge is implied.

## Architecture backlog (not implied by the migration center)

- Durable, resumable cross-domain staging/job worker with bounded processing,
  retry leases and safe replay for large files.
- Versioned, administrator-managed mapping definitions and schema evolution
  beyond the current built-in profiles and existing history column mapping.
- Generalized source-identity crosswalk across vehicles, contracts, customers
  and additional modules; use existing canonical IDs and identity registries.
- Persistent, actionable CRM directory exception queue for reviewing individual
  rows, and audited correction/merge workflows.
- Full historical document, accounting and other-domain migration adapters.
- Controlled rollback/compensating actions and cutover rehearsal evidence for
  each adapter, with approval and restore testing.

The existing domain-specific services are the foundation of these later
capabilities; the shared workspace does not claim they are implemented.

## Verification record — December 21, 2026

- Full TypeScript check passed; targeted lint and diff whitespace checks passed.
- Collections, CRM directory and migration unit suite: 90 files, 559 tests passed.
- Fresh, loopback-only Collections migration test database: all 230 existing
  Prisma migrations applied; schema validation and generated-schema comparison
  passed.
- Isolated integration suite (Collections and CRM directory): 32 files,
  151 tests passed after correcting a synthetic phone number to canonical E.164.
- Signed-in local browser showed the migration center and identity reconciliation
  summary. No actual customer relationship was confirmed during verification.
- Independent reviewer checked scope, recovery evidence, direct receipt
  navigation, legacy link rejection, and financial write boundaries.

This verification supports local review of the implemented increment, not
production cutover or certification of the deferred architecture backlog.

## Phase 2 — controlled exception resolution and staging

Entry point: `/administration/data-migration`. The central workspace links to
Exceptions, Identity reconciliation, Mapping versions and Background staging.
Phase 2 adds three tables to the existing database, each with a required
organization foreign key; it does not introduce a new customer registry,
servicing ledger or operational database.

| Workspace | Allowed transition | Evidence / boundary |
| --- | --- | --- |
| Exceptions | Open → reviewed exclusion, verified duplicate, or proven recovery; reopen reviewed exclusions | Retain original attempt and audit. Duplicate verification identifies an existing canonical customer; does not merge or modify it. Earlier CRM batches may reconstruct skipped records only from the exact original file and creation audit. |
| Identity | Candidate → manager-confirmed canonical customer link | Conflicting evidence and ambiguous identities block confirmation. Names alone, address agreement, and prior import suggestions are not sufficient. No changes to payment or consent. |
| Mapping | Current version → new immutable version | Organization, profile, expected version, reviewer and reason recorded. Supported profiles: contracts, payments, notes source-history review. Mapping changes never post or establish financial authority. |
| Staging | Queued → fenced worker lease → validated/failed/expired/cancelled | Customer directory and supplementary customer/vehicle details only. Scoped permission is rechecked before and after processing. No import commits from worker; re-upload original file into existing preview/confirmation flow. |

### Worker operations

An authorized manager may use the monitor to process pending validation, or an
administrator may run the bounded worker explicitly in the intended environment:

```shell
node node_modules/tsx/dist/cli.mjs scripts/run-migration-worker.ts --execute
```

Configure a recurring supervised worker with the intended database connection
before relying on unattended background processing. The worker only validates
staged identities; original upload bytes are not retained by the job. It stores
only normalized fields needed for validation, purges them on terminal completion,
and sweeps expired payloads (24-hour eligibility limit) while running. During a
worker outage, overdue payloads can remain stored until the next sweep. Job
summaries describe validation at a point in time, not the current portfolio or a
committed import. Explicit original-file review remains required. No schedule is
installed or activated by these code changes.

Exceptions are different from transient jobs: skipped CRM identity evidence is
retained to support authorized staff resolution and audit. Management must adopt
an approved retention/archival policy for that evidence before production rollout.
No full source workbook, credit application, transaction ledger or contact
consent is copied into the new exception/job records.

### Phase 2 boundaries and rollout

- Do not activate a worker against operational data until management reviews the
  implementation, privacy policy and execution configuration.
- New mapping versions apply only to the supported history-review profiles.
- No automatic duplicate merge, financial cutover, live communication or
  payment posting. Unresolved identities remain separate and excluded.
- Financial snapshots still use the existing direct import, validation and
  approval workflow. No background financial import adapter is introduced.
- Recovery is retry, cancel, expiry or evidence-based disposition; this is not
  a generalized financial rollback facility.
- Migration is additive; roll back application code independently if needed,
  preserving review/job audit records. Do not drop the added tables to recover a
  deployment without a separately approved retention and recovery plan.
### Phase 2 verification and management gate - December 21, 2026

- Full TypeScript check passed. Focused lint and change whitespace checks passed.
- Regression suite: 93 files, 571 tests passed. Isolated database integration:
  35 files, 161 tests passed, including migration exception, mapping, identity,
  durable job and existing Collections/CRM coverage.
- Fresh isolated PostgreSQL database: all 232 migrations applied. Prisma schema
  validation passed; schema comparison showed the same pre-existing drift as
  Phase 1, with no additional Phase 2 drift. Standard client generation was
  blocked by a Windows native engine file lock. Generated the client into an
  alternate location, verified engine hashes, and updated generated client code
  without replacing the locked engine; exercised new delegates in integration.
- Independent code review identified upload bounds/authorization, stale summary,
  payload retention and cross-organization vehicle evidence issues. Corrections
  were independently re-reviewed with no remaining blocking findings.
- Signed-in isolated browser review covered the hub, exceptions, mapping,
  background jobs and identity screens at desktop and narrow widths. Saved and
  reloaded a synthetic mapping version and verified identity filtering. The
  standalone Playwright test could not launch Edge in the managed Windows
  runtime; visual checks used the in-app browser instead. Automated browser
  regression remains outstanding.
- No production database, integration provider or live customer was used. The
  original committed baseline remains intact. No commit or deployment was made.

Management gate: review the implemented scope, staged-data retention and worker
supervision, then authorize a commit separately. Production rollout requires
successful automated browser regression and an approved retention/worker plan.

### Management-approved pilot operating policy - December 21, 2026

Management approved the following **pilot policy and supervision plan**, not
production deployment, data deletion, or worker activation.

| Data class | Pilot handling |
| --- | --- |
| Normalized staged identity payload | Ineligible after 24 hours; cleared on terminal completion or next worker sweep. Never retain original workbook bytes in jobs. |
| Import receipts, mapping history and audit events | Preserve; do not delete or rewrite earlier evidence to conceal an unsuccessful attempt. |
| Open identity exceptions | Keep necessary evidence available to authorized reviewers until resolution. |
| Resolved exception evidence | GM reviews archival eligibility quarterly. No automatic purge before approved applicable retention and legal-hold requirements; preserve the disposition and audit trail. |

**Supervised background processing plan (not installed):**

- GM is accountable; administrator owns scheduler configuration, monitoring,
  permission changes and incident triage. Use a dedicated approved execution
  identity and the intended database connection. Do not expose credentials or
  payloads in scheduler logs. The service rechecks submitter permissions.
- Schedule one bounded worker pass each minute, up to 10 jobs per pass,
  using the existing `--execute` command. Avoid scheduler overlap; fenced
  two-minute leases protect abandoned work, with at most three attempts.
- Record run timestamp, exit status, and non-sensitive ready/failed/swept
  counts; alert the administrator if no successful run for five minutes or
  there is a recoverable failure backlog. Independently check expired staged
  payloads were cleared after a healthy sweep.
- Stop the schedule on access, database, repeated failure or retention
  incidents. Review the affected job in the monitor, retry eligible transient
  failures or re-upload the original file for expired/terminal jobs. Restore
  normal runs only after the administrator verifies the fix and the GM
  authorizes resumption. No direct ledger or customer-record writes by worker.
- Before activation, prove scheduler, monitoring, alert delivery and stop/
  restart on synthetic data, approve the retention/legal-hold schedule, and
  separately approve deployment. The existing manual bounded pass remains
  available for isolated review; this policy does not install monitoring.

### Browser verification follow-up - December 21, 2026

Installed Edge reproducibly exited during initialization, before any page
loaded (Crashpad named-pipe failure). The official Playwright-managed Chromium
headless shell launched successfully. The explicit
`PLAYWRIGHT_BROWSER_CHANNEL=bundled` option in the Playwright configuration
selects that browser; existing Edge/channel defaults are unchanged. For a
local fixture, install it with
`node node_modules/@playwright/test/cli.js install chromium --only-shell`,
set the fixture-only environment described in COLLECTIONS_PARALLEL_TESTING.md,
and run `node node_modules/@playwright/test/cli.js test collections.spec.ts migration-phase2.spec.ts`.
Use a private browser download/test output directory, not source control.

Both Phase 2 browser cases passed: five workspace routes at desktop and
phone widths, manager mapping save/reload, supplementary historical report
staging/deduplication/validation/reload, revalidation/cancellation/reload,
receipt scan, exception and identity filtering, and collector permission
denials. Record-level exception dispositions and identity-link persistence
are covered by isolated database integration rather than browser mutations.

The neighboring Collections suite initially failed at two different read-only
navigation calls during development compilation. Both target routes returned
HTTP 200 in the isolated server log. The browser harness now retries only one
aborted GET navigation, logs it, and still requires the destination and
substantive assertions; all write actions remain single-attempt. The full
screen/accessibility check and the three workflow/permission cases passed in
focused reruns. Full TypeScript, targeted lint, and independent review of the
follow-up passed. No operating data was used.

Final combined Playwright run against the reviewed test files: **6 passed**
in 1.4 minutes (2 migration, 4 Collections); no retries were reported on
this run. The four previously missing neighboring browser cases are now
verified. The approved pilot operating policies are recorded above. The
management walkthrough and explicit scoped local commit authorization are
the remaining gate; production remains inactive.

## Phase 3 — Incremental synchronization and reconciliation (local refinement)

The synchronization center is available at `/administration/data-migration/synchronization` from the migration hub. It projects the existing organization-scoped financial, supplementary and CRM receipts, persisted exceptions, validation jobs, financial reconciliation and readiness evidence. There is no new ledger, customer database or schema migration.

- Financial report previews distinguish newly discovered, changed and unchanged normalized source records. Unchanged records still retain immutable dated source evidence; an exact-byte replay is rejected. Confirmation rejects stale evidence, legacy local-origin collisions and contradictory linked identity evidence instead of allowing an older preview to overwrite newer data. Candidate registry rows are locked and rechecked; normalized name-only suggestions remain unconfirmed. The import screen displays blocking row evidence and disables confirmation. Exact duplicate bytes remain blocked even if relabeled with a later date; a repeated unchanged source file therefore needs independently verified new report evidence before it can count toward readiness. The existing missing-account review safeguards remain; a structurally valid report is not proof of a complete source export.
- Source ownership is explicit and read-only during parallel operation. Imported evidence does not grant contact consent, change a verified customer/vehicle link, approve recovery, close an account, or transfer financial authority. Supplementary and CRM imports remain separate from financial snapshots.
- Financial reconciliation and readiness reuse the existing authorized comparison and policy checks; no duplicate accounting engine or automatic posting. A recorded receipt, a validated job and a reconciliation pass are distinct outcomes. The cutover lock remains in force.
- The new center separates latest reported date from latest attempted upload, identifies exact-file recovery and unresolved observations, and links to canonical exception, import, identity, ledger and readiness workflows. Receipt observations are bounded to the recent authorized history (100 Collections and 100 CRM receipts); job and exception counts are organization-scoped. These counts do not certify worker heartbeat or legal readiness.
- Corrective financial transactions remain in the existing authorized posting/reversal workflow. No direct writes from the synchronization center, configurable ownership-transfer policy, automated connector polling or production worker activation are included. Existing pilot retention and supervision policies remain in effect; worker installation/alert delivery and production cutover require separate management authorization.

Do not treat the code refinement as approval to deploy or activate live financial processing. The latest committed baseline remains preserved pending management review and explicit scoped commit authorization.

### Phase 3 verification — December 21, 2026

- Final affected-domain unit regression: **97 files, 594 tests passed**.
- Final isolated database regression: **37 files, 167 tests passed**. The fixture database has all 232 migrations applied. No new schema migration was necessary. An earlier parallel browser/database rerun exhausted PostgreSQL connection slots (four Stage 12 failures); all four passed in the sequential rerun with the fixture browser server stopped. Do not overlap the browser server and broad integration suite on this small fixture cluster.
- Browser: **6/6** combined Collections and migration scenarios passed using Playwright's bundled Chromium, with synthetic data and external requests blocked. A follow-up visual review identified clipped mobile table columns; the revised labeled vertical records passed the desktop/phone scenario again, including an explicit no-horizontal-table-overflow assertion. No live provider or real customer operations were exercised.
- Independent review and re-review: source ownership proof, linked-identity conflicts, canonical relationship locking, and organization-scope consistency strengthened; responsive semantics reviewed. No outstanding material review blocker. Named table captions are a possible accessibility improvement.
- Targeted ESLint and whitespace checks passed. No unrelated worktree changes were staged or removed. Production data, scheduler activation, cutover authority, and the Phase 2 commit remain unchanged.
- Final full TypeScript verification (`tsc --noEmit --incremental false`): passed after the review and responsive changes.
