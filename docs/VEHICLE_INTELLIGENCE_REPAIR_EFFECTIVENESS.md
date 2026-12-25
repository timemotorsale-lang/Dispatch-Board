# Vehicle intelligence: repair effectiveness

Management entry: Diagnostics → Repair effectiveness (`/diagnostics/repair-effectiveness`). Use the reporting period, repair type (customer or recon), and accessible location filters. The comeback register can find a closed repair by exact RO number; record a return against its original QC-passed job and review the existing case without reopening the original repair.

## Measurement rules

- Completed repair requires formal closure, recorded handoff, release authorization, and qualifying QC evidence. Missing evidence is shown separately.
- 7, 15, 30, 60 and 90-day windows count unique completed orders with a full observation window. Multiple cases do not inflate the numerator. A return is a reported case linked to the original order; it does not establish fault.
- First-pass QC counts jobs with recorded initial inspection results, not vehicles or all repair orders.
- Possible repeats require an unambiguous matching VIN and exact normalized intake concern, and are research leads, not diagnoses or established failures. No recorded return is not proof of a successful first-time repair.
- The report is scoped to authorized repair locations, uses recorded history only, and requires a narrower selection if more than 5,000 records would need analysis. No customer identity details are displayed on the analytics page.
- The original work type, vehicle group, reason category, review status, and recorded responsibility are separate dimensions. No employee disciplinary score or automatic assignment is produced.

## Review and regression

Unit coverage: `src/tests/unit/repair-effectiveness.test.ts`. Related coverage: repair knowledge, shop completion domain/schema, and service-close parts domain. Browser coverage: `src/tests/e2e/nhtsa-repair-effectiveness.spec.ts` (requires the isolated pre-existing synthetic NHTSA browser environment, owner and collector session fixtures, and the guarded SQL fixture `src/tests/fixtures/repair-effectiveness-review.sql`). Apply the SQL only to the isolated `dispatch_collections_nhtsa_fixture` database after its synthetic `syn-nhtsa-ro` is seeded. Never run this against dealership or production records.

The browser scenario verifies denominators, desktop/mobile rendering, search of a formally closed repair, recording and retrieving a linked return, review transition, and role restrictions. Set RUN_NHTSA_PHASE2_BROWSER=1, PLAYWRIGHT_SKIP_WEB_SERVER=1, PLAYWRIGHT_BASE_URL to the isolated loopback server, NHTSA_TEST_PORT to its port, and COLLECTIONS_BROWSER_FIXTURE_PATH to the synthetic session fixture. Run the spec using Playwright Chromium with one worker.

No database migration, external catalog synchronization, production deployment, or historical-data backfill is required for this feature.
