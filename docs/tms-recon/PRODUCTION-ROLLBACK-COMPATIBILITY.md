# TMS Shop & Recon release compatibility and rollback gate

Applies to releases containing `20261227190000_planned_outside_vendor_intake` and `20261227190100_confirm_planned_vendor_arrival`. Baseline before these migrations: `f834d36` (or any application image whose Prisma client requires `ServiceVisit.arrivedAt` or `RepairVendorWork.sentAt` to be non-null).

## Before the approved deployment

- Use the existing manual main-branch production deployment after successful CI for the exact revision. Preserve the production configuration, secrets, retained image and verified pre-migration PostgreSQL snapshot. The deployment workflow verifies a restore into a disposable database before applying migrations. Record the backup filename, time, baseline revision, and owner-approved release window. Do not run seed or demo-data jobs on production.
- The migrations are additive/relaxing: existing non-null historical dates are preserved. Planned outside-vendor work may truthfully have neither a dealership arrival nor vendor receipt until the event happens. The follow-up migration permits updating the immutable `ServiceVisit` arrival only once when the exact planned vendor event supplies evidence. Do not overwrite historical arrival or custody evidence.
- Deploy and verify with the new nullable-aware image. Older images generated against required date fields can fail to deserialize null rows and older workbenches can fail when formatting them. Keeping the previous image is necessary for recovery but is **not** proof that it is safe to run against the evolved database.
- Before reopening the release to staff, verify the intended revision on `/api/health`, login, an existing customer RO and inventory RO, and the planned vendor workflow using agreed acceptance data only. Actual arrival, repair approval, accounting posting and external communications must remain explicit, governed actions. Do not fabricate a production test receipt or financial transaction.

## Read-only preflight before considering an older-image rollback

This check is for an authorized production recovery operator only, not a request to access or change production. Confirm the intended host, Compose project and database. First initiate the approved maintenance window and quiesce **all** application writers (including staff, API callers, schedulers and background workers); otherwise the result can immediately become stale. Keep the database available for the following read-only query. Run again before any rollback decision if writers resumed. Do not print connection credentials or individual vehicle/customer identities.

Run from `deploy/docker` using the production project's existing `.env` and both Compose files, consistent with [Tailscale deployment](../TAILSCALE_DEPLOYMENT.md). The following uses only the database container's configured credentials (not a local preview database), and returns aggregate counts. It performs no mutation, migration, seed, or reset.

```bash
docker compose --env-file .env -f compose.yaml -f compose.tailscale.yaml \
  exec -T db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -X -v ON_ERROR_STOP=1 --username="$POSTGRES_USER" --dbname="$POSTGRES_DB"' <<'SQL'
BEGIN TRANSACTION READ ONLY;
SELECT count(*) FILTER (WHERE "arrivedAt" IS NULL) AS service_visits_without_arrival
FROM public."ServiceVisit";
SELECT count(*) FILTER (WHERE "sentAt" IS NULL) AS vendor_work_without_receipt,
       count(*) FILTER (WHERE "sentAt" IS NULL AND "plannedOutsideVendor") AS planned_vendor_work_without_receipt
FROM public."RepairVendorWork";
ROLLBACK;
SQL
```

- If **either** `service_visits_without_arrival` or `vendor_work_without_receipt` is nonzero, do **not** run an older image that assumes non-null dates against this database. The count includes every null row, not merely open orders or a location filter. If the query fails, the database target is uncertain, or no result is available, treat compatibility as unverified and do not roll back.
- A zero result for both is necessary but not sufficient. Check the intended older image's schema and supported command/evidence semantics against all recorded post-release activity (notably direct vendor receipts, discrepancies, recovery purchase orders, supplier credits, invoice/approval state). Verify representative reads in a disposable copy while writers remain quiescent before approving an image-only rollback. Do not infer compatibility from health alone.
- Choosing `recon_mode: OFF` can hide the board; it **does not undo schema migrations or make the previous image null-safe**. Keep staff access to the affected intake/workbench path restricted during recovery via approved operational controls. All external communications and accounting actions remain subject to their existing authority gates.

## Recovery decision

1. Prefer a **forward fix** retaining the new schema and all truthful planned-date, custody, financial, and audit evidence. Build, test migrations and representative existing/history/planned records on isolated data, complete exact-revision CI, and deploy through the governed process.
2. If no safe forward fix is available and a pre-migration database restore is considered, stop and seek explicit release owner approval. The restore can discard every transaction after the snapshot. Preserve a separately verified current snapshot first; document the interval and inventory/repair, payment, parts, approval, vendor and audit records affected, reconcile those transactions with their accountable owners before restoring access, and define an auditable recovery/replay plan. Use [Docker restore procedure](../DOCKER_DEPLOYMENT.md#restore-procedure) with the production Compose override, after separately verifying target, chosen backup, restore rehearsal and operator approval. Do not restore over live data as a routine image rollback.
3. Never fill unknown arrival/receipt dates with guessed timestamps, force every planned vehicle into received status, delete planned repair orders/evidence, disable mutation-protection triggers, or reapply `NOT NULL` as a workaround. Actual receipt must be recorded only when it actually occurs through the governed workflow.
4. Record the chosen recovery path, preflight counts, backup references, exact image revision, reconciliation outcome, health and representative operational verification. Resume staff and worker activity only after release owner sign-off.
