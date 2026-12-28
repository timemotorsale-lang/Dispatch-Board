# Vehicle Recon refinement — acceptance checkpoint

Branch: `codex/vehicle-recon-refinement` (baseline `f834d36`, merged production-release fix). Scope: dealership inventory check-in and planned outside repair. This is a review candidate, not a production release.

## Operational outcome

- Check-in carries the exact canonical vehicle ID directly into a focused acquisition/intake form instead of an unrelated active-inventory worklist. The form displays year/make/model, full VIN, stock, color and recorded odometer; the user does not select the vehicle again.
- Confirm dealership-controlled acquisition explicitly, enter the remaining acquisition details, and establish/confirm inventory in one governed transaction. Return to the same check-in and retain the concern; establishing inventory is not physical custody or repair authorization. Existing active records are reused; a mismatched return context is rejected. Generic vehicle selectors now show VIN and color.
- A concern is entered once; it supplies the default vendor scope, and a staff member can add genuinely different inspection findings/scope later.
- A planned outside repair creates a canonical RO and scheduled vendor work without inventing arrival, departure or physical custody. The workbench distinguishes plan/transport, actual receipt, inspection and estimate/parts list, manager decision, parts delivery/repair, and actual return/QC. Approval and evidence are enforced by the server, not only the interface.
- Existing Classic in-house repair paths, role permissions and module rollout controls are retained. New migrations permit unknown arrival/sent dates only for planned work and a narrowly guarded first actual receipt update; unrelated service visit intake evidence remains immutable.

## Verification and safety

The isolated local PostgreSQL schema `dispatch_board_e2e_tms_recon_refinement` contains synthetic records only. No production records, configuration, real external communications, merge, push or deployment were changed. Local rollout flags were enabled for this fixture only. The focused browser journey passed: selected VIN/color/odometer, carried concern, no vehicle selector, rejected missing ownership acknowledgement, exactly one confirmed unit, no custody event, returned to original intake, and persisted after reload. Focused regression batch: 47/47 tests passed. Additional vendor and full release verification are tracked separately below.

Before release: independently review the complete diff, run the native Linux CI journeys, verify both vendor and in-house workflows in a review environment, obtain operational approval, then use the normal production deployment workflow. Do not bypass rollout or authorization gates.

### Additional evidence — 2026-12-27

- Authenticated Chromium API/DB journey passed (1/1): planned RO and vendor work with null arrival/sent times, legacy false handoff rejected, evidence required for actual receipt, estimate/parts gates, actual parts delivery, physical return, and passed QC. Confirmed two actual custody events and ten vendor history events. The database trigger exception was discovered by this test and corrected.
- Independent review complete: exact vehicle return context, authorization/custody gate, chronological events, immutable receipt, approval snapshot protection, and required parts delivery reviewed; identified bypasses addressed. New focused journey specs included in the native Linux CI browser-journeys suite with isolated fixture rollout flags. Native CI and complete production-build/visual acceptance are not yet established.
- Vendor workbench browser verification (1/1, 17.6s): actual page shows the planned receipt action, disables receipt without evidence, and reload transitions to vendor findings after receipt. Vendor-focused unit batch 67/67; selected ESLint passed. These batches overlap with the focused intake regression tests and are reported separately rather than summed.
- Recon board projection: 22/22 tests passed, including a planned order with null arrival retaining its vendor-pending flag and next action. Planning workspace displays `Not yet received` rather than formatting null dates.
- Broader repair-order, workbench, shop-completion, shop-recon workflow and performance regression batch: 117/117 tests passed across eight files using the isolated DATABASE_URL.
- Full project TypeScript (`tsc --noEmit --incremental false`, 8 GiB Node heap): passed after addressing both nullable-arrival consumers. `git diff --check` passed. Local preview login returned HTTP 200 at `http://127.0.0.1:55630/login`; this is a session-hosted review only, not a permanent or production server.

### Local VIN-decoder recovery

The restricted Windows review session was terminated upon a live NHTSA request. The local preview network guard now supports an explicit offline option; the workstation launcher sets it for localhost:3000. VIN validation and canonical duplicate checking still run; the existing manual-confirmation form is used when live decoding is unavailable. Production decoder behavior is unchanged. No production records were copied. Network guard tests 2/2 and intake unit tests 27/27 passed; exact reported VIN returned valid identity, no duplicate in isolated database, manual-entry instruction, HTTP 200, and healthy app afterward. A genuine browser transport failure now requests reconnect/retry instead of implying duplicate checking completed.
- Intake presentation correction: a validated VIN with unavailable provider decoding now shows non-ready `Not decoded` rather than green `Decoded`, an amber actionable notice with direct focus on Year, and an incomplete confirmation button is disabled. Actual Chromium test using the reported VIN passed (HTTP 200 preview; correct not-decoded status, warning action, field focus, disabled incomplete confirmation). Intake regression 27/27 passed. No live decoding or database write was claimed.
