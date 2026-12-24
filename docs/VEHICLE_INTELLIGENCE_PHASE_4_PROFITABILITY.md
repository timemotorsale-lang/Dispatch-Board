# Phase 4: Acquisition & vehicle profitability intelligence

Management enters at **Portfolio intelligence → Acquisition profitability**, or uses **Compare history** on a vehicle. The screen is read-only and uses existing records; no schema, price, purchase approval, repair status, or accounting changes are made.

## Evidence and limitations

| Measure | Source and inclusion rule |
| --- | --- |
| Population | Authorized inventory ownership cycles acquired or closed within the selected 90/180/365/730-day period. Limit 1,000 candidates; exceeding it returns no partial totals. Counts are cycles, not necessarily unique vehicles. |
| Comparable identity | Valid canonical VIN and exact year/make/model, using current manufacturer-attributed configuration fields from the same VIN and rejecting conflicts. Model-level history with missing configuration is separate, never used for exposure. No fuzzy model matching, and current specifications are not assumed to be archived historical as-of snapshots. |
| Acquisition cost | Exactly documented incurred acquisition cost, not independently audited payment. Ambiguity or missing evidence remains unknown. |
| Repair costs | Exact linked inventory-recon work orders in the inventory cycle, whose current closing evidence matches a saved management cost review. Approved repair cost snapshots are not a live reconciliation of subsequent payroll, supplier, or vendor changes. The mean per reviewed repair order is weighted by number of reviewed orders. |
| Recon per cycle | Complete reviewed direct cost across all exact linked reconstruction orders in a closed cycle; no linked orders does not establish zero expense. Independent inventory-cost ledger expenses are not added to these reviewed RO costs because they may duplicate expense. |
| Time to frontline | Calendar days from financial acquisition to first verifiable authorized release and completed post-release check. Not a generic lifecycle status or forecast. |
| Time to sale | Calendar days from financial acquisition to approved sale associated with a reconciled delivery. The matched approved sale price is not actual cash received, net proceeds, or independently reconciled revenue. |
| Known-cost gross | Matched approved sale price less documented acquisition plus complete reviewed internal recon costs for that same closed inventory cycle. It excludes unverified and non-RO costs and is not accounting gross profit. |
| Work and repeats | Coded work from QC-passed exact authorization/closing scopes, repeated work categories across distinct linked repair orders, and explicitly linked comeback reports within the cycle. These are evidence for further review, not diagnosed recurring defects or proof of fault. |
| Exposure | Historical distribution of documented acquisition plus complete reviewed recon pairs on the same closed cycle. Requires at least three distinct VINs in the same verified configuration. Each ownership cycle contributes one observation; the selected vehicle/VIN is excluded from its own comparables. An optional entered-offer scenario adds the proposed purchase price to the same paired recon observations. This is known-cost exposure only, not projected resale profit or a purchase recommendation. |

## Review indicators

Red indicates observed negative known-cost contribution; amber indicates documented repeat signals or insufficient comparable records. Green means historical evidence is available, not that a purchase is recommended or the vehicle is safe. Evidence counts and source cycles remain accessible. No notes, vendor identifiers, customer data, or raw VINs are displayed in the report.

Access is limited to active General Managers with location-scoped registry/inventory/cost permissions and relevant exact repair-order read permissions. Explicit denials and field restrictions are respected conservatively. Missing or inaccessible data is not presented as zero.

## Isolated verification

The guarded fixtures `src/tests/fixtures/acquisition-profit-source-review.sql` and `src/tests/fixtures/acquisition-repair-history-review.sql` are restricted to `dispatch_collections_nhtsa_fixture` and require the prior synthetic NHTSA review fixture. The integration test establishes two recon cost review records through the existing management API. The expected case is $8,000 documented acquisition, $400 reviewed recon ($200 per RO), $10,000 matched approved selling price, $1,600 known-cost margin, 6 days to frontline, 24 days to approved sale, repeated electrical work and one reported comeback. With one distinct VIN, historical exposure and offer scenario are withheld. Pure aggregation tests cover the positive three-VIN scenario, signed margin, missing values, configuration conflicts and duplicate exclusions.
