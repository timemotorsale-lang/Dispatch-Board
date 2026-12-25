# Actual repair cost reconciliation

## Workflow
Diagnostics → Repair costs → Review costs. A manager with the repair and financial permissions at the repair order's location records actual allocated payroll, consumed parts, vendor services and other direct expenses. Every amount requires an evidence reference, including zero. The optional approved procurement budget permits actual parts variance; warranty expense is a subset of the entered costs, not an additional charge.

A review belongs to the currently closed repair order and its verified closing package. Each revision binds the closing event, package, invoice and cost evidence, reviewer, and timestamp. If source evidence changes, the previous revision remains in history but no longer contributes to current analytics. A repeated identical command is idempotent; a conflicting request or outdated version is rejected. A repair order without a valid closing package cannot be reconciled.

The management register includes verified direct cost, net sales less direct cost (customer repairs only), matching coverage, warranty expense, procurement overruns, and recon cost grouped by canonical vehicle within the selected period. Net sales must independently pass the existing invoice reconciliation. This is direct contribution before overhead, not final accounting profit. Comeback cost remains separate. Reconciliation does not create or change invoice, payment, inventory, payroll, or general-ledger entries.

## Scope and rollout
The workflow is manager-attested allocation, not automatic payroll or supplier invoice matching. Do not treat a proposed labor rate, vendor quote, or inventory standard cost as actual expense. Use actual payroll allocation and supplier evidence; reflect credits/returns once. Do not enter card or bank account numbers or payroll details in reference fields. Historical reviews remain stored; the detail screen shows the latest 20.

Apply the additive Prisma migration through the usual release process only after approval. Do not test against production. The synthetic browser and integration tests require an isolated loopback database and synthetic sessions.
