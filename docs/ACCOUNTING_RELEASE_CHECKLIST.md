# Accounting Console production readiness

Run the steps in order. A local walkthrough, a connected account, or a locked shadow month does not by itself establish usable company books.

| Step | Evidence that advances the release | Current preview limits |
| --- | --- | --- |
| 1. Protect operational accounting | Keep Wave official. Inventory all bank, card, loan, payroll, subscription and processor accounts. Confirm scope and chart with the accountant. | Wells Fargo and Capital One are the named statement institutions. The app does not have production consent or connection credentials. |
| 2. Reconcile a real month | Obtain the original statements and corresponding Wave detail. Tie each opening, movement, closing and prior-month carryover. Record any unresolved discrepancies without forcing a match. | The comparison starts December 1, 2025, then works forward by month. No real month has been reconciled in this preview. Synthetic tests do not count toward this step. |
| 3. Tie the parallel ledger | Load reviewed opening balances. Compare journal totals and the trial balance to the same Wave cutoff. Tie subledgers to AR, AP, cash, financing, and inventory by VIN. Review ongoing and reversal workflows for all revenue pathways. | Manual shadow journals and one vendor invoice path are available. Other source adapters and approved mappings are not complete. |
| 4. Review taxes and year-end | Record the actual taxpayer entity, federal and Minnesota registrations, accounting methods, return names and start dates. Validate sourced rules and accountant outputs separately from actual submitted returns and payments. | No entity-specific calculation, filing or payment capability is released. |
| 5. Release in stages | Confirm authorized environment, restore and rollback proof, access across roles, monitoring and deployment verification before widening use. Design the Wave cutover with a last official cutoff and explicit reconciliation sign-off. | No production rollout has occurred. |

To verify accounting changes locally, run `npx vitest run accounting-console` from the accounting worktree. Use the application's isolated accounting preview for the four browser spec files named `accounting-console`, `accounting-shadow-journal`, `accounting-shadow-periods` and `accounting-vendor-source`. The fixtures explicitly require the isolated preview database. Never point these files at production.
