# Vehicle intelligence phase 2 — review increment

Branch `codex/general-next-refinement`; baseline `fb27f1cf`. No production data or deployment. Existing NHTSA catalog remains read-only. Apply the new Prisma migration only in an authorized environment; the migration has been applied to the isolated browser fixture.

## Operational workflow and reference benchmarks

- Mitchell 1's public [1Search Plus documentation](https://mitchell1.com/shopconnection/differences-1search-classic-1search-plus/) describes searching model, component, code or symptom and reviewing bulletins before test and repair procedures. Adapt the *order* of work: search the scoped public catalog, select a lead, record the reason/next test, and reopen the same diagnostic case. We do not have Mitchell's licensed test or repair history database.
- [ALLDATA Repair](https://www.alldata.com/us/en/repair) documents OEM diagnostic procedures, DTCs and TSBs. The Dispatch Board public-data research workspace keeps the original source record, model, import date and research status; it does not claim equivalent licensed OEM procedure coverage.
- Benchmarks are public product documentation, not signed-in vendor observations; role restrictions, persistence and exception handling are original Dispatch Board design requirements, not inferred vendor behavior.

## Delivered scope

- Catalog Coverage & Matching Center under Administration → Data Migration → NHTSA. Active registry vehicles, whole-registry manifest-index status counts (bounded to 5,000 vehicles), searchable paginated detail, exact matches, canonical VIN-derived verified configuration, curated alternative models, missing identity or unavailable/stale sources. Open the same vehicle in Vehicle 360 for review. Index counts refer to the scanned registry and imported data; no match is not proof that there are no communications.
- VIN review history on Vehicle 360 → Safety: general manager records an external lookup result or dealer referral with a source reference and next action/evidence. Valid nonduplicate canonical VIN required, optimistic identity check; prior VIN reviews explicitly marked. No automatic recall clearance or warranty eligibility assessment.
- Diagnostic troubleshooting → TSB / Service Bulletins: search by symptom, code or component; select a catalog record, retain the exact year, make, model, variant, record ID, record snapshot, dates, source and technician/manager's reason. Stored as a research lead, separate from observed diagnostic evidence. Existing diagnostic case/evidence access, ownership and rollout required; case version and vehicle version checked when saving. Closed cases read-only. Request IDs are idempotent and bound to normalized request identity.
- All entries are append-only. Rechecks and dealer responses append history rather than overwrite. No automated provider call to record a decision; no changes to RO stage, diagnostic confidence, parts, estimates or QC.

## Deferred / boundaries

- Coverage center does not yet create global model aliases, infer fuzzy matches, or discover new candidate names from arbitrary public catalog shards. Current curated options are strictly year/make/model specific. A separate source-derived candidate index and management approval workflow are needed for broad alias expansion; no automatic cross-variant union.
- The on-demand registry coverage rollup uses v2 manifest membership rather than reading every catalog shard; row detail validates readable records. Scope is bounded at 5,000 active vehicles and visibly labeled. No automatic warranty eligibility, VIN campaign feed, dealer response integration or licensed OEM tests. No autonomous diagnosis.
- Existing troubleshooting console has legacy illustrative labels unrelated to the new review workflow. Separate refinement recommended to remove them before general operational rollout.

## Safe browser verification

Dedicated fixture `dispatch_collections_nhtsa_fixture` on isolated loopback DB port 55538, app port 55537. Synthetic manager, assigned mechanic, and collector sessions, synthetic vehicles `synthetic-clarity-generic`, `synthetic-clarity-verified`, synthetic RO/case `syn-nhtsa-case`. No real customer records used. Read-only public catalog path points to the previously verified official import. Browser external requests and non-allowlisted writes blocked. New browser spec `src/tests/e2e/nhtsa-phase2.spec.ts` requires explicit environment opt-in and this equivalent fixture. Use only an isolated fixture and avoid ordinary app database.

Review destinations (fixture server):
- `/administration/data-migration/nhtsa/catalog-coverage`
- `/vehicles/360/synthetic-clarity-verified?section=safety`
- `/diagnostics/cases/syn-nhtsa-case/troubleshooting`

Owner approval is required before commitment. Separate authorization required for merge, pilot or deployment.

## Verification and review record

- Model matching authenticated browser gate: passed against the imported catalog (PHEV 18, keyword battery 2, BEV 12, VIN-derived selection; contradictory and anonymous requests rejected).
- All NHTSA unit suites: 13 files / 83 tests passed. Scoped Phase 2 TypeScript and ESLint: passed. Prisma schema validation and migration in the dedicated synthetic DB: passed.
- Guarded Playwright regression: passed with bundled Chromium (Edge launch denied by managed Windows runtime; use `PLAYWRIGHT_BROWSER_CHANNEL=bundled` and installed `PLAYWRIGHT_BROWSERS_PATH`). Manager coverage, search, VIN review and replay; assigned mechanic saves and reopens research lead; collector denied. Desktop/mobile visual captures inspected. Standalone fixture walkthrough additionally verified warranty referral, missing VIN, mismatched case/vehicle rejection and original source snapshot.
- Independent review: initial findings resolved (diagnostic evidence access, immutable request fingerprint, current VIN/version, case version, historical VIN warning and busy form). Final reviewer found no material blockers in the defined slice; minor input hardening applied.
- Full repository regression and live operational pilot not run. Production not modified. Status: **Waiting for owner walkthrough and commit approval**.