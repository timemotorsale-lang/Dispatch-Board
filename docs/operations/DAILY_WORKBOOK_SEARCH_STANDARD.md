# Daily workbook search — TMS operating standard

## Outcome
Staff should find recorded work and received-money evidence from Daily Priorities without knowing the original entry date. Preserve role visibility and existing source records. Search is read-only; a workbook receipt is distinct from a posted Collections ledger entry, and a customer-reported payment is not proof of receipt.

## Workflow
- Search directly below the workspace heading. Two characters minimum; use customer, amount, receipt/reference, VIN, stock, task, or payment terms.
- Match all query terms, in any order, using explicit payment aliases and amount variants. Search stored text before applying bounded result limits. Independent receipt quota prevents general report entries from burying receipts.
- Search all visible dates across quick updates, checklists, focus, report seeds, and tasks. Current operating records remain searchable from the workspace snapshot. Payment search uses existing Collections module, company and account visibility checks; a missing or failed source cannot prove that money was never received.
- Show source type, date, owner/status, and source navigation. Another staff member's workbook result is read-only for a manager; the staff-report link opens the day's manager review (not an exact receipt editor). Expand read-only results to inspect full evidence. Own receipt links open the source seed with date and scope.
- Payments · All dates is a one-click search across visible historical receipt and payment evidence. Each page displays up to 30 matches per source; Load more retrieves the next page without a fixed 45-day cutoff. Narrow by name/amount/reference as needed. No mutations, extra permissions or database schema changes.

## Verification / next phase
Test old receipt retrieval, order-independent names, amount formatting, reference, module-off/assigned-only access, manager read-only access, and page order. Review using real authorized local data, comparing a known receipt to its original source. Do not fabricate missing payment evidence.
Future phases: source/date/tender filters and cursor pagination for stable large datasets; CRM sales deposits, rental and service payment sources through their existing authorization policies; universal receipt reconciliation and a dedicated indexed search service if measured latency warrants it.

## Enterprise reference
- Microsoft Dataverse search: relevance and grouped source records, individual search terms, synonyms and full result navigation. https://learn.microsoft.com/en-us/power-apps/user/relevance-search
- QuickBooks Online transaction search: searchable transaction amount, reference and date, with advanced filters. https://quickbooks.intuit.com/learn-support/en-us/help-article/bank-transactions/search-transactions-quickbooks-online/L4hBemuUP_US_en_US
