# Vehicle & Repair Intelligence — Phase 1 handoff

Branch: codex/general-next-refinement. This increment establishes the shared public-data foundation; it is not the complete four-phase initiative. No production migration or deployment is required by this increment.

## Capability matrix

| Capability | Before | Phase 1 |
|---|---|---|
| VIN identity / specs | Single VIN decode, limited mapping | Expanded vPIC mapping, validated batch service (50 VINs), per-VIN outcomes |
| Canonical specs | Live preview not reconciled | Governed fill-only reconciliation, source/time/mapping attribution, conflict result, audit, optimistic version |
| Recalls | Model-level advisory | Dedupe, urgent parking guidance, explicit freshness and availability; VIN confirmation still external |
| Complaints | Small sample | Deduplicated counts, grouped bars, truncation and source state; not failure rates or diagnoses |
| Manufacturer communications / TSB | External link | Indexed official TSV catalog, exact YMM and local keyword search, source and coverage labels |
| Defect investigations | Disconnected | Indexed official investigation TSV catalog, local query and source |
| Workspaces | Different entry points | Shared model-level intelligence in intake, Vehicle 360 Safety, technician recall/bulletin detail |
| Verified VIN campaign and warranty status | External review | Not implemented; model records remain advisory |
| Parts, labor, repair recommendations and QC | Existing separate workflows | No automatic changes; next phase |
| Fleet acquisition, portfolio intelligence and knowledge loop | Separate workflows | Later phases |

## Public catalog setup

The application can perform official model-level recall and complaint API lookups. The offline catalog requires an operator-authorized archive import; do not treat empty/not-imported data as no records.

1. Obtain NHTSA manufacturer communications and investigations archives from https://www.nhtsa.gov/nhtsa-datasets-and-apis. Refer to https://static.nhtsa.gov/odi/ffdd/tsbs/TSBS.txt and https://static.nhtsa.gov/odi/ffdd/inv/INV.txt for format.
2. Extract the official TSV files. Record the archive publication date (not the download time). Use an approved directory outside generated app/cache paths with sufficient storage.
3. Set NHTSA_PUBLIC_CATALOG_DIR in the app and importer environments to the same directory.
4. Run:
   - npx tsx scripts/sync-nhtsa-public-catalog.ts --kind communications --source-as-of YYYY-MM-DD --file <extracted TSV>
   - npx tsx scripts/sync-nhtsa-public-catalog.ts --kind investigations --source-as-of YYYY-MM-DD --file <extracted TSV>
5. Use repeat --file for multiple source files; --replace is explicit for replacing a prior catalog. Publication is atomic and the previous generation is preserved on failure. The source archive date, import date, match scope, and stale status (after 14 days) remain visible.
6. Verify sample matched and not-matched vehicles against the official site before operational use. No actual archive ingestion or official network test occurred during development.

Public data lookups do not send VIN or concern to model-level recall and complaint endpoints. Process cache is bounded and not durable across restarts; stale results are visibly marked. The VIN decode endpoint sends VIN only to the official vPIC service. Manufacturer data is not proof of installed equipment, applicability, warranty, diagnosis, or a mandatory repair. Never bypass manufacturer procedures or VIN-specific recall verification.

## Subsequent phases

2. Add VIN-specific verification records and recall/warranty referral workflow, symptom/DTC-linked evidence, repair order intelligence with technician acceptance and traceability. Add actual catalog import verification and isolate browser testing first.
3. Integrate evidence-driven parts/labor/estimate and QC handoffs, repeat repair detection, internal verified repair cases; no autonomous parts ordering or safety clearance.
4. Portfolio/acquisition intelligence, source maintenance and refresh, performance analytics and knowledge feedback with records and reporting coverage.

## Verification boundary

Focused synthetic unit/route/repository tests and scoped type/lint checks. Browser, real external responses, real catalog ingestion, persistent database reconciliation and full application regression are separate approval gates. Nothing was committed or deployed.
