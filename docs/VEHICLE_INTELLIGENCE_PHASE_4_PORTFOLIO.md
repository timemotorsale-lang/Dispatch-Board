# Phase 4 — Portfolio and acquisition intelligence (initial slice)

The new management worklist at `/vehicles/portfolio-intelligence` is accessible from Acquisition & Appraisal. It uses the existing inventory and registry records, NHTSA catalog index and VIN-specific review history. It does not replace the acquisition, catalog maintenance, vehicle safety, repair effectiveness or repair cost workspaces.

## Operating model

- Acquisition cases: pre-inventory evidence/appraisal/authorization, offer, commitment, watch, insufficient, reversal review and exception statuses. Cases that created an inventory unit are handled through the inventory scope rather than counted twice in the same view. Closed, declined, cancelled, rejected, reversed and handed-off cases are excluded.
- Open inventory: units without a closed date or closed operating state, excluding sold, delivered and wholesale/other disposition stages. Counts represent cases or units in the selected location scope, not unique VINs.
- Catalog coverage is derived from the same immutable manifest generations used for index membership. Source date/import date, missing source, and the existing 14-day freshness rule are distinct from VIN review outcomes. A positive index match is only a model-level research lead; it does not guarantee that a document is readable or applicable to the specific vehicle.
- Canonical active identity with a valid VIN and year/make/model is required. Duplicate/merged identities are excluded from positive classification; ambiguous model variants use the existing verified vPIC configuration decision rules and are never broadened silently.
- Recall status is the latest non-case-specific recorded VIN review at or before report time. A mismatched VIN, unknown source, missing check or undetermined check remains reviewable. A recorded no-open outcome is not current clearance; no live lookup on portfolio load.
- The review worklist prioritizes missing identity/configuration, missing or stale catalog inputs, and unresolved VIN review outcomes. No inference about condition, buying value, diagnosis, warranty, repair authorization, margin, pricing, inventory release or safety clearance is made.
- Access requires an active General Manager with global registry view and eligible location registry/inventory view capability. Explicit denies and constraints are respected conservatively, including per-row owner checks. The report uses the fixed application organization context, not a user-provided tenant. Counts and pagination are capped; selections exceeding 1,000 candidates are not partially reported. Search/view filters affect the worklist only, not the scoped summary.

## Verification

- Focused TypeScript check and unit regressions cover verified aliases, partial/missing sources, stale source, VIN checks, permissions, counts and filters.
- Guarded synthetic SQL fixture `src/tests/fixtures/vehicle-portfolio-intelligence-review.sql` adds only isolated case/unit records. `src/tests/e2e/vehicle-portfolio-intelligence.spec.ts` requires explicit isolated server configuration and asserts manager/collector access, scope tabs and links to the exact existing records; requests are read-only, same-origin and third-party connections are blocked. Desktop/mobile screenshots and mobile overflow check included.
- No new financial writes, schema migration, scheduled production job, data transfer or release-gate change. Future Phase 4 refinements can incorporate governed acquisition outcomes and historical trends once the underlying records provide appropriate completeness, provenance and permissions.
