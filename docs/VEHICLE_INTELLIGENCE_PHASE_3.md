# Vehicle intelligence phase 3 — repair research handoff (increment 1)

Branch `codex/general-next-refinement`; baseline `229af3ad`. Existing uncommitted Vehicle 360 layout and unrelated migration work preserved. This increment requires no new schema migration.

## Outcome and scope

Phase 2 recorded public catalog leads on a specific diagnostic case, but staff planning an estimate, sourcing parts, or checking a repair had to navigate back to diagnostic research. The first Phase 3 increment makes that evidence available in context without creating another record or changing an approval.

- RO workbench (summary and stages), Labor Guide / estimate editor, Parts Operations, Parts Search Workbook and Final QC: a compact **Diagnostic research** disclosure appears only when authorized research exists. It follows the selected RO, clears when the record changes, and opens the exact diagnostic case in a new tab without discarding the originating draft.
- Case concern is explicitly current; original research notes, author, time (Central), NHTSA ID, captured catalog model and source date/status are retained. Repeated notes under the same captured source and identity status are grouped, with earlier notes expandable. Prior VIN or YMM and incomplete/duplicate identity are visibly flagged. Matching VIN/YMM is not confirmation of equipment or bulletin applicability.
- `GET /api/repair-orders/[id]/research` checks existing repair-order read/location access, registry read permission, and every candidate case's diagnostic evidence and identity boundaries. SQL selects only accepted public catalog leads on the exact organization, RO and vehicle. Response is private/no-store and contains a small projection rather than raw snapshots. Up to 50 newest candidate records before case permission filtering; the displayed count is not the total history. No cross-RO or manager-only VIN review records are included. Known access failures fail closed; other read failures remain advisory.
- No mutation, automated recommendation, financial or customer-facing document change, repair authorization, parts demand, purchase, estimate, test result, QC clearance or completion transition. The originating diagnostic case retains all evidence and remains the authority.

## Verification

- Focused regression after final grouping: 8 unit test files / 122 tests passed, including 7 research handoff tests. Scoped TypeScript and ESLint passed.
- Independent review of service, authorization, client selection, integrations, tests and grouping: no material blockers.
- Isolated synthetic database `dispatch_collections_nhtsa_fixture` port 55538; app port 55537. Guarded Playwright scenario `src/tests/e2e/nhtsa-repair-research.spec.ts` passed with explicit fixture and isolation opt-in (same configuration as Phase 2). Verified six existing research notes on `syn-nhtsa-ro`, five entry points, keyboard/pointer interaction and earlier-notes expansion, manager and assigned technician reads, collector/anonymous denial, nonexistent RO rejection, forged query parameters ignored, and reload preserving the same records. Browser requests restricted to GET; no production data or changes. Desktop/mobile captures inspected; expanded grouping keeps one source heading and older notes on demand.
- Browser review URL: `http://127.0.0.1:55537/vehicles/repair-workbench?repairOrderId=syn-nhtsa-ro&workflow=shop` (synthetic manager session; service must be running). Open **Diagnostic research**, then earlier notes and the case link. Check the same disclosure on parts, estimates and QC. Reopen the workspace to refresh research saved elsewhere.

The fixture has one synthetic RO with research; unit coverage tests a mismatched RO/vehicle and restricted diagnostic evidence. A real second same-vehicle RO fixture and full repository regression are not part of this verification. Owner walkthrough and explicit commit approval remain required. No deployment or pilot authorized.

## Next increment

Build repeat-repair detection and verified repair outcome feedback using the existing RO, diagnostic conclusion and verification histories. Distinguish exact vehicle history from similar-vehicle cases; admit only independently verified outcomes to the internal knowledge library. Do not infer a repair, part fitment or QC pass from a catalog lead.
