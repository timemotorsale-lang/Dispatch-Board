# Repair cost preparation from source records

Phase 3 follow-up: management can prepare costs at **Diagnostics → Repair costs → Actual repair cost** for a closed repair order. No new schema is required.

| Expense | Preparation | Management evidence |
| --- | --- | --- |
| Labor | Completed authorized QC-passed job clocks, grouped by technician; exact payable cents computed from individually entered hourly cost rates. | Documented payroll allocation and explicit rate for each technician. Clock time is not payroll cost. |
| Parts | Exact supplier receipt line linked through procurement and installation, reconciled with the verified closing package. | Confirm net allocated procurement cost, discounts/credits, and no duplication. Receipt costs are candidates, not settled accounts payable. |
| Outside service | Exact accepted RO-linked vendor work and approved posted payable invoice lines. | Confirm actual expense and separate embedded parts or other costs. |

Missing, conflicting, ambiguous, or incomplete evidence does not imply zero. Manual cost entry remains available; no automatic financial posting, rate registry, payroll connection, or accounting adjustment is introduced. A failed advisory read leaves the existing authorized manual workflow available.

The server re-reads selected source evidence in the save transaction, validates exact source fingerprints, amounts, and references, applies existing amount/role/version checks, and preserves the calculation and source records with the review. Source-assisted values must be re-applied (or explicitly entered with manual evidence) when revising. Review history displays the retained evidence as of the revision date. The existing closing-package freshness rule remains unchanged: the detail page flags changed source fingerprints when current evidence can be read. Later independent supplier or payroll changes require manual re-review; the application does not continually reconcile accounting sources or automatically invalidate prior reviews on those changes.

Synthetic verification is restricted to the isolated `dispatch_collections_nhtsa_fixture` database. After the existing `repair-cost-review.sql` fixture, use `repair-parts-cost-candidate.sql` and `repair-cost-source-vendor.sql`; the expected costs are $45 labor (90 minutes at $30/hour), $65 supplier receipt (distinct from $60 installed stock valuation), $20 outside service, $130 direct cost, and $150 contribution on $280 net revenue. Warranty expense is a subset, not an extra cost.
