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
