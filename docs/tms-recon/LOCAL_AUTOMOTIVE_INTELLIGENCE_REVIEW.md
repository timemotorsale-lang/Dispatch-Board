# TMS Recon local automotive intelligence review

Scope: isolated synthetic local application on `feature/tms-recon-board`. This is not a production deployment.

## Start the full-browser review

From the Windows workstation, stop the previous preview with Ctrl+C in its terminal, then run:

```powershell
& "C:\workspace\dispatch-tms-recon\scripts\Start-TmsReconReview.ps1" -VerifyNhtsa -RestartIsolatedDatabase
```

Keep the terminal open and visit http://127.0.0.1:55619/recon-board. The launcher checks the expected branch, loopback port and synthetic PostgreSQL database/schema; it does not use the production database. An existing preview must be stopped by its operator first. The restart switch checks that the database is the exact synthetic cluster and that no other client is connected before stopping it, then starts it under the new review session. If it is recovering after an interrupted shutdown, wait for recovery and rerun. Avoid starting the review against a database owned by a temporary test process.

The optional `-CatalogDirectory` argument selects a trusted local public catalog. The default points to the NHTSA snapshot imported on December 23, 2026. Missing manifests are reported; they are not treated as empty verified coverage.

## Allowed capabilities and limits

- On-demand HTTPS GET: official vPIC VIN specifications; NHTSA model-year/make/model recall campaigns and consumer complaints. Probes use a public example VIN, no customer records. Individual VIN recall completion still requires manufacturer/dealer confirmation.
- Manufacturer communications, TSB index and defect investigations: local indexed NHTSA snapshot, with source date, exact model/verified variant and keyword filtering. No archive downloads or live catalog updates in review. The index does not substitute for licensed OEM service procedures or current vehicle-specific warranty eligibility.
- `NHTSA_PUBLIC_CATALOG_READ_ONLY=1` disables application-level imports, downloading, worker execution, queue requests and schedules. Shared worker state is ignored; it is not presented as review activity. It does not change the snapshot's operating-system file permissions.
- The local preview fetch guard allows only the approved NHTSA read endpoints and loopback fetches; redirects are rejected, and outbound credentials/headers are stripped. This is an application-level fetch guard, not an OS firewall. External SMS/email and callbacks remain off. No new third-party provider is enabled; every future provider needs an explicit endpoint and privacy review.
- Native startup probes report each endpoint's actual HTTP response and elapsed time. A timeout is not a zero-match result. The application retains its existing manual intake and stale/unavailable safety-data states.

No production flags, data, messaging or scheduling are changed by this launcher. To update the catalog, use the separate authorized catalog synchronization workflow outside the review.
