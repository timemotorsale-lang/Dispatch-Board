# Source-linked vendor journals

This workflow is for a clean shadow ledger or one in which manual vendor journals have already been reconciled against vendor invoices. Do not enable it against an existing ledger with unreviewed historical vendor journals. A stable invoice link prevents repeat source-linked journals, but the system cannot reliably identify an arbitrary historical manual entry as the same invoice. The preparer confirms that no manual journal already covers it. Wave is unaffected.

Only posted, untaxed vendor invoices are eligible in this slice. The source fixes the amount, date and payable or receivable direction. A preparer chooses the offset and a different reviewer posts it. If a source changes during review, discard the obsolete draft and prepare a new one from the reviewed source. Archived vendors are excluded.

A posted source-linked journal may be reversed using the normal exact-line reversal. In this preview the original keeps its invoice identity after reversal. A corrected replacement must deliberately reference the invoice and linked reversal in a separately reviewed manual journal. A dedicated source-linked replacement workflow and migration of existing manual vendor records are still required before widening use.
