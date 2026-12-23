# NHTSA Data Synchronization Center

## Entry point

Administration → Data migration & reconciliation → NHTSA Data Synchronization. The general Data Synchronization Center also links to it.

General Manager only. The catalogs are public/shared across the application, not financial records or customer data. Browser actions queue a bounded job or configure a daily schedule; they never supply a URL/path, download in a request handler, or start a process. No database migration is required.

## Local/host setup

Use a durable absolute directory, shared by the app and worker. For local Windows PowerShell (example, change to the correct workspace):

```powershell
$env:NHTSA_PUBLIC_CATALOG_DIR = Join-Path (Get-Location) '.dispatch-board-data/nhtsa-catalog'
npm run nhtsa:worker -- --execute --watch
```

The web app must be started/restarted with that same environment variable. In a second terminal, set it to the SAME absolute path and start the usual local application. Prefer a supervised worker service for production, with the same storage mount and configuration as the web app. No production service is installed by this change. Do not run a legacy manual TSV importer concurrently with the worker.

The worker polls once per minute. From the workspace, queue Synchronize all, watch each catalog status, and enable Daily synchronization only after a successful controlled import. The enabled scheduler queues work once per Central-time day; an existing manual attempt for that source that day counts as the daily attempt. Without a running worker, requests remain queued. A recent heartbeat is evidence of a recent pass, not proof of a service supervisor.

For an isolated, one-pass check: npm run nhtsa:worker -- --execute. An unconfigured app shows setup required.

## Source coverage and guardrails

- Manufacturer communications / TSB: complete official detailed TSV archive set by received date, 2010 through current year. Not a guarantee of all vehicle model years or OEM repair instructions; excludes CSV and overlapping old archives.
- Investigations: official FLAT_INV.zip (NHTSA investigation archive).
- VIN specs, recalls, complaints are separate on-demand APIs, not claimed to be synchronized locally.
- Official listing supplies archive update dates; earliest required archive date is the displayed date. Downloads only from fixed NHTSA HTTPS destinations, no redirects or user-supplied URLs. Bounded downloads and streaming ZIP verification before import (up to 1.5 GiB per expanded file, 4 GiB combined). Catalog generation uses bounded disk partitions and exact vehicle shards; legacy make/year snapshots remain readable. Atomic generation publication; failed imports preserve previous active manifest. Exact unchanged archives reuse the current generation; changed generations remain on disk for recovery. Review storage and retention before long-running production operation; no automatic destructive cleanup.
- Automated coverage replaces the active source catalog; review any wider manually imported coverage before enabling.
- No customer data is sent. Manufacturer communications and reported investigations are evidence leads, not verified VIN applicability, defects or repair decisions.

## Failure and recovery

1. Recent runs distinguishes queued, running, completed, failed and interrupted jobs. Active catalog data status is separate from sync attempt status.
2. Check storage and connectivity; retry a failed source once the cause is resolved.
3. If worker recovery is required, confirm prior worker is stopped; run npm run nhtsa:worker -- --execute --recover. Then restart the watch process and explicitly queue any interrupted work again.
4. If the short .sync/state.lock is abandoned, stop the web app and all workers; inspect recorded host/PID and confirm it is not active, preserve a backup of state, then remove only the verified orphaned mutex. Do not delete catalog generations or bypass a live worker. Run recovery if a worker lock remains. If state JSON is invalid, restore a known good backup with the operator; never reset automatically.

## Release gate

Synthetic tests cover authorization, queue/worker scheduling and concurrency, metadata, source archive extraction and publication. Before pilot, use isolated real official downloads for both datasets, check source counts and actual vehicle matches, verify browser user flow and responsive views, measure memory/storage, then obtain management approval. No real archive import, deployed worker, or production schedule is implied by code implementation.

### Controlled local trial — December 23, 2026

The first full official download was completed in isolated local catalog storage; no production database was used. Both source manifests reported December 23, 2026. Communications: 5,683,439 source rows, 102,680 skipped, 4,078,518 distinct communication/vehicle matches; 53,724 exact-vehicle shards. Investigations: 154,521 source rows, 8,335 skipped, 28,691 distinct investigation/vehicle matches; 16,207 shards. All referenced shard files were present. Counts represent records associated with a specific year/make/model, not the number of unique campaigns or standalone documents. Published storage occupied approximately 2.32 GiB before filesystem overhead.

The initial archive size rejection was corrected with streaming extraction and disk partitioning. The first successful communications publication exposed oversized worker history from a full manifest; compact state summaries and explicit recovery preserved the published catalog and finished the queued investigation import. The failed attempts remain in history. The local watch worker is running; daily automatic scheduling remains off pending approval.

Representative exact-model catalog checks included 2019 Ford Fusion (160 communications), 2024 Toyota Camry (75), 2015 Ford Explorer (124; five investigations, including EA17002), and 2017 Ford Fusion (256; one investigation, RQ22004). The 2018 Honda Clarity generic model label returned no results, but the specific CLARITY PLUG-IN HYBRID label returned 18 communications and one investigation (DP22005). Exact-model results do not establish VIN-level applicability; verified configuration-based alias handling is a separate improvement. No actual repair decision was made from the trial data.
