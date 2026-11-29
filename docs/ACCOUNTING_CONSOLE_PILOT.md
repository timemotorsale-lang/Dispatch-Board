# Accounting Console pilot

Open **Legal & Accounting → Accounting Console**. This workspace captures reconciliation evidence and proposed allocations. **Wave remains the official ledger.** No action sends funds, writes to Wave, files taxes, or locks a Wave period.

## Access

- A General Manager can create accounts, save reusable CSV mappings, manage the sandbox feed, and review.
- A user assigned the **Accounting bookkeeping** duty and an active location in the configured organization can import, match, and prepare allocations.
- **Accounting review** plus an active location permits approvals and pilot close. The latest person who edited an allocation cannot approve it. An approved allocation can be exported as a controlled worksheet, not a file that auto-posts a Wave journal.
- The current deployment resolves one organization server-side. A request cannot select a different organization. Do not enable the console as a multi-organization service without migrating identity and authorization to explicit tenant membership.

## Pilot sequence

1. Add one working account per bank/card source and equivalent Wave ledger account.
2. Choose an account and date range. Upload or paste a complete single-account statement and its corresponding Wave detail. Enter each source's opening and ending balance independently. A complete date range can contain zero transactions. Use matching inclusive period dates. Normalize signs consistently. For card balances, for example, a debt is negative and a payment reducing that debt is positive in the pilot's cash-equivalent view.
3. Review file coverage and expected balance movement before import. For files without stable detail-row IDs, use full overlapping periods. Identical rows are matched by occurrence count, not by amount alone. A changed stable ID in a statement or ledger report is rejected rather than overwriting evidence. Resolve conflicting reports with the source before importing. Sandbox events are the only inputs allowed to model provider changes and removals in-place.
4. Match the bank and Wave. When including processor evidence, select the full payout batch and make sure its net equals both the statement and book totals. Amount/date suggestions are candidates, never verification. In the pilot, openings must agree, and Wave-only timing items need a specific clearing explanation. Opening carryovers not yet reconciled must be resolved in Wave before pilot sign-off.
5. Prepare and independently approve any allocation for a missing book entry. Export the worksheet once for controlled manual entry in Wave. Record the exact export reference in the Wave entry memo. Import a later report and choose the distinct matching Wave row as evidence. The console validates account, amount, reference and import timing, not the final category treatment in Wave. The reviewer must verify the split accounts on the official entry.
6. Resolve every unexplained difference and outstanding allocation. Sign off the pilot period. Review and reopen with a reason if later information changes the result.

## Guided month-end checklist

Open **Close Center → Month-end** and choose the month. Start with Bank & cards to open the next account task with its matching date range. Use **Back to close checklist** to return to that month. Signed account rows also open their reconciliation evidence.

Record a supporting report or worksheet reference for receivables, payables, vehicles and financing, and cutoff and adjustments. Calendar quarter-end adds a deeper review. December also adds the fiscal year-end handoff. These are staff-reviewed references to official evidence, not automatic subledger reconciliations or copies of the reports.

An accounting reviewer can sign off the checklist for a completed month only after applicable account sign-offs, opening-balance continuity, and the required evidence are in place. The checklist retains the report-set reference, preparer and reviewer identities, account balances, and statement and Wave import references used at sign-off. If a bank sign-off changes, the checklist flags it. Reopening the checklist requires a reason and preserves the previous sign-off while requesting new review evidence.

The checklist sign-off does not close Wave or freeze the preview ledger. Preview balance sheet, profit and loss, and trial balance links open as of the selected month-end. The existing preview period lock is separate. Use approved Wave reports for official books and tax handoff.

## Purchases

Use **Purchases → Inventory purchases** to check stock acquisitions and commitments that do not yet have a stock record. Missing VINs, source evidence, actual acquisition costs, receipts and title readiness are flagged. Open the exact stock record or acquisition case to resolve the gap. An item with operating evidence is not necessarily matched to cash or booked in Wave.

**Purchases → Bills** lists vendor payables without mixing in loans, receivables, or voided drafts. It reuses Vendor Billing to receive a bill, approve work, record one repair batch payment or view the saved settlement. **Purchase items** suggest descriptions and categories on bill lines, and suggestions are editable in the existing draft workflow. They do not post journals or replace vehicle inventory.

From the close checklist, **Bills we owe** opens documents dated through the cutoff and uses payment allocations effective through that date. Approval status is current, so the worklist is not a historical payables report. **Vehicles & financing** opens stock acquisitions through the cutoff, with current operational evidence and open acquisition follow-ups. Use official Wave records to verify the balances and ledger postings.

## Integration coverage

| Source | Implemented behavior | Not part of this pilot |
| --- | --- | --- |
| Dispatch Board | Recent dated sold-deal status and posted vendor records, with links and organization scope. A sold reference does not assert a cash receipt. | Automatic accounting postings, comprehensive historical backfill, inventory cost movements. |
| Bank and card | Complete CSV statement evidence. Saved explicit per-account mappings. | Live bank credentials or automated daily sync. |
| Wave | Flat journal detail or statement-shaped single-account CSV, with explicit mappings and optional exact Wave account filter. Grouped reports must be flattened before import. | Wave OAuth, Wave writes, or replacing the official books. |
| Merchant processor | CSV payout detail, signed net amounts, gross and fee detail when supplied, and full payout matching. | Live Stripe, Square, or other provider API until the actual processor and access are verified. |
| Test feed | Isolated CSV event replay, test-only pause and disconnect, posted/pending/removed versions. | External network connection, automatic refresh, or use as statement evidence. |
| Payroll, lender, tax | Not implemented in this slice. | Live filing or payment, tax planning and automated rules, annual packages, statutory reconciliations. |

For Wave export formats consult [official data export](https://support.waveapps.com/hc/en-us/articles/4411360860692-Download-your-account-data) and [account transaction report](https://support.waveapps.com/hc/en-us/articles/38991118101908-View-and-understand-your-account-transactions-general-ledger-report). Apply the new database migration only through the project's normal release process. The pilot uses an organization-scoped state record with optimistic concurrency and explicit data limits. Before scaling to multiple stores or years, move high-volume imports and audit records to independently paginated tables without losing original event history.

## Validation

Measure reconciliation and allocation time for one real month against the previous process. Require no unexplained statement, supporting-schedule or Wave differences and no duplicate postings before proposing a cutover. Real-month validation and external provider access are pending until authorized records and configurations are available.
