# Accounting Console architecture and rollout

## Outcome and scope

Build a complete accounting and bookkeeping module under **Legal & Accounting** in Dispatch Board, on `codex/accounting-console`. The owner sees the as-of position and its evidence. Staff see the next action. The reviewer controls close and correction. This is the whole accounting module, not a rewrite of Dispatch Board. The existing Wave pilot is the first working slice, not the finish line.

## Architecture

- **Operational facts.** Sales, inventory, rentals, service and vendor systems retain their authority for their own events. Accounting consumes stable organization-scoped event IDs, revisions and explicit reversals. A sale, an invoice, a payment, a bank settlement and a tax obligation never substitute for one another.
- **Evidence and integrations.** Keep private source files, content hashes, selection rules and coverage separate from normalized observations. Version observations, preserve external IDs and tool timestamps, use provider adapters and persist sync cursors. Support approved file fallback. Keep authorization and secrets on the server, scope by membership and account, and make sync status and gaps visible.
- **Subledgers.** Build receivables, payables, VIN inventory and asset, cash/processor, deposit and loan/servicing schedules that tie back to their source, journal and settlement. Do not net the same party's receivable and payable without a separately authorized accounting event.
- **Ledger.** Wave remains authoritative through shadow validation. Build the new ledger separately in shadow mode with immutable posted entries, balanced debit and credit lines, accounting date, dimensions, approval and period controls. Keep proposed entries distinct from posted entries. Use normalized tables and scoped indexes for high-volume data before live rollout. Maintain a reversible migration from the pilot records.
- **Close, reporting and tax.** Derive close readiness and financial statements from evidence and postings on an as-of basis. Show provisional versus reconciled versus signed off. Build independently verified schedules, snapshots, exports and an obligation register. A tax scenario does not post, pay, or file. An accepted filing requires an acknowledgment.

## Milestones and release gates

| Milestone | Staff outcome | Evidence required to advance |
| --- | --- | --- |
| 1. Evidence and reconciliation | Import bank, card, Wave and processor files, match money, propose and approve allocations. | Replays cannot create duplicates. Grouped payouts, discrepancy recovery and access boundaries pass in the browser. |
| 2. Month-end command queue | See all accounts for a selected month and jump to the exact missing import, reconciliation, allocation or reviewer action. | New accounts do not create fake historical blockers. Missing data cannot appear signed off. Reopening updates the queue. |
| 3. Operational subledgers | Capture purchase, sale, service, rental, lease and vendor events once. Track AR/AP, deposits, asset movements, financing and settlement. | Each pathway has approved recognition policy, source trace and reconciliation fixtures, including reversal and late funding. |
| 4. Integrations and ledger | Import continuously from verified providers, compare double-entry shadow books to Wave, and show trustworthy statements and forecasts. | Isolated connector checks; duplicate, replay and failure recovery; exact shadow trial balance tie-out and approved opening balances. |
| 5. Tax readiness | Track obligations and evidence throughout the year. Prepare a sourced year-end package and planning scenarios. | Confirm Minnesota/federal entity profile, methods and registrations. Validate reviewed tax policies and filing acknowledgments independently of amounts posted. |
| 6. Complete rollout | Run an authorized real close, train staff, deploy in stages and switch the official ledger only when approved. | Real month ties to statements, subledgers and Wave without unexplained differences. Validate restore, access, migrations, monitoring and rollback. Verify each deployed role through the normal console. |

## Algorithms to guide implementation

1. **Import and deduplication.** Identity is organization, provider/account and stable external ID when available. Otherwise use exact normalized row fingerprints and occurrence counts only within verified complete report coverage. Replay imports and updates without creating new postings. Quarantine conflicting observations and preserve data for review.
2. **Matching.** Propose exact reference and amount first, then unique date-and-amount and documented grouped settlements. Verify equal signed cents across the selected evidence. Ambiguity stays visible. Do not infer funding or create income from bank activity already explained by a payout.
3. **Journal posting.** Convert only approved source events into deterministic posting proposals. Verify total debits equal credits by entity and currency. Enforce idempotency and period status in the same transaction as the append. Corrections use linked reversal and replacement entries.
4. **Close.** Calculate statement roll-forward and book roll-forward independently. Apply supported timing items, confirm no unexplained difference, and require every applicable subledger and reviewer step. Never equate a pilot sign-off to an official ledger lock. Reopening leaves prior evidence and approval history intact.
5. **Tax readiness.** Resolve entity, transaction, sourcing and effective date before applying a reviewed rule. Compute scenarios separately from the actual obligation and payment record. If an input, rule or registration is unknown, surface the review needed rather than inventing a rate, due date or accounting treatment.

## Integrations and why they are needed

| Integration | Why it matters | What to build and verify |
| --- | --- | --- |
| Bank and credit-card statements and feeds | Reconciliation takes the most staff time. A connection reduces repeated entry, while the actual statement anchors the period balance. | Keep CSV fallback. Set up each approved institution and account separately, test date and sign conventions, validate duplicates, pending-to-posted transitions, reconnect and historical gaps. Compare a full synced month with the issuer statement before trusting coverage. |
| Wave | The existing official ledger provides opening balances, posted entries and an independent comparison during rollout. | Start with account detail, trial balance and financial statement exports. Evaluate authorized API access only against verified coverage for the actual business account. Match by account and effective date, retain original evidence, and never send pilot entries to Wave automatically. |
| Payment processors | Gross sales, fees, refunds or chargebacks may arrive as one net payout. Seeing only the bank deposit makes revenue allocation unreliable. | Add each processor once confirmed. Test each gross/fee/refund/chargeback event, settlement and payout ID, webhook replay, and the link to the corresponding bank entry. Keep a statement-upload path. |
| Dispatch Board operational sources | Revenue pathways already know the vehicle, customer or vendor, agreement, and business event. Using that ID reduces re-entry and erroneous classifications. | Use organization-scoped adapters for deals, inventory, service, rental, lease, vendor billing, deposits, and recurring subscriptions. Build staging plus exception queues. Verify cancellations, partial funding, split transactions, and one source event producing one approved posting set. |
| Payroll and recurring expenses | The bank withdrawal alone does not explain payroll liabilities, reimbursements or period expense. | Keep detailed personnel records in their authorized source. Import controlled payroll summaries and recurring charge evidence, compare payroll payment and withholding settlements, and prevent each from being booked again as expense. |
| Minnesota and federal tax references and accountant exchange | Monthly obligations and planning need traceable dated rules and a clean handoff. | Link official sources to reviewed versioned rules, distinguish estimates from submitted amounts, and export schedules and source links. Support acknowledgments and recorded payments before considering any authorized filing connection. Do not build an automatic payment or filing assumption into the accounting ledger. |

Use a common connector setup flow with an owner, authorized account, read scope, last good sync, coverage, status and controlled re-authentication. Display a failed or partial connection as incomplete, preserve the last trusted evidence, and make retry and file fallback available. Keep provider credentials in the server's configured secret store. Do not treat a test feed or a successfully imported file as a live connection.

## Current build status

The local preview covers evidence imports, reconciliation, reviewed allocations, sandbox connection setup, a per-account and cross-account close queue, and read-only vendor receivables and payables. Vendor balances are one subledger view, not the company's consolidated AR or AP. The Shadow ledger adds normalized USD journals, a separate reviewer, posted lines that cannot be edited, linked reversals, and an as-of trial balance. Its initial chart and manually entered source references are for parallel testing, not an approved recognition policy. The next slice will add period locking and source-linked posting proposals, starting with posted vendor documents. Complete financial statements, production provider connections, tax packages, and cutover remain open. The synthetic sign-off checks do not establish continuity between real consecutive statements.

## Decisions and access needed during rollout

Continue independent coding and synthetic verification while these are pending. For real validation, use authorized redacted or protected Wave exports, bank/card statements and processor reports for the same month. Confirm the actual processor and banks before choosing a live connection. Confirm the entity classification, accounting method, tax registrations and close authority with the owner/accountant. Production credential activation, filing/payment authority and any Wave cutover need explicit, documented decisions at their respective gates.
