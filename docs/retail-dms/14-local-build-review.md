# Local Retail DMS build and owner walkthrough

The reviewed checkout is `C:\workspace\dispatch-retail-dms`, branch `codex/retail-dms`, baseline `0a123730` with working-tree changes. The merge base with origin/main is `9c8c0551`. The preview uses synthetic dealership accounts and a dedicated PostgreSQL database.

## What to review

1. Launch the local preview following [the preview guide](04-preview-and-pilot.md). Sign in as Morgan, the synthetic general manager. Open Retail DMS from beside CCC Home and choose the preview buyer under My next actions.
2. Open the cash worksheet. Record the sale price, deal number, stock number, owner and revision. As Avery, the front-desk coordinator, open the same deal under Shared cash deals or from the preview buyer in Customer 360. Change a worksheet term. Reload as Morgan and verify the amount, owner and edit history. An old browser tab should receive a conflict when saving its superseded revision.
3. For a cash sale with a linked packet, open the Money action as Morgan. Enter the agreed obligation, then record each confirmed cash, Zelle, credit card or debit card receipt against its original reference. A split payment can use multiple receipts. Check the net after a refund and reopen the workbench. Packet signing, received funds, settlement and physical delivery each have independent evidence.
4. Review the document checklist, one signed version, a title correction and a promised repair. Use the applicable document or follow-up action. After a completed handoff, open the history and compare the recorded custody actor and time with Inventory.
5. Open Retail performance from Command Center as Morgan. Drill into the stock cycles behind the counts. Use Avery's account to check the restricted report. From the deal, prepare the internal handoff, review and edit its text, then copy. Confirm sensitive data is limited to facts that account can already see.

The initial demo buyer is **Synthetic Retail Preview Buyer**. The saved draft is **retail-dms-preview-cash**. Some steps require creating the associated synthetic packet and evidence. Automated database fixtures exercise later lifecycle stages separately from this initial walkthrough.

## Milestone evidence

| Milestone | Delivered locally | Evidence and remaining acceptance |
| --- | --- | --- |
| E0 | Deal, buyer, document, unit and custody relationships mapped. Signed, verified payment, release and title use distinct source actions. | Cash continuity uses draft ID, active jacket, canonical vehicle and exact inventory unit. Both staff roles were exercised on persisted records. See [the cash evidence sheet](13-cash-evidence.md). |
| E1 | Cash sale, active packet, receipt verification and custody history. Correct handling of released reservations and replay. | Database proof includes signed upload, payment event, readiness hold, denied self-approval, independent authorization, delivery and reload. The third synthetic inventory manager supplies independent approval in that proof. The two-person approval pairing needs a dealership decision. |
| E2 | Retail Today, Deal Workbench, manager decisions, shared cash terms, related links in Customer 360 and the inventory deal entry. | Signed-in HTTP checks confirmed shared editing, persisted values on reopen, retained owner, denial for a non-pilot account, and a direct Customer 360 link. One warm local HTTP response from Retail Today to the saved deal took 35 ms. This measures server response only. Complete the human baseline comparison in 09 during review. |
| E3 | Aging and separate transport, recon and frontline clocks in the manager report. | Fixtures exercise repeat stock cycles, return to recon and missing history. |
| E4 | Recorded costs, projected gross, price revisions, sale approval details, reconciliation link and categorized payment receipts. | Gross moved from $4,495 to $3,995 after a source price change. Realized gross requires authoritative reconciled revenue and costs linked to this stock cycle. |
| E5 | Jacket requirements and versions, title milestones and linked promised-repair tasks. | An isolated test exercised title correction, replacement evidence, review, an idempotent reminder and completion history. Government filing status requires its own evidence. |
| E6 | Trade-in worksheet selected because cash sale facts and trade documents already have authoritative sources. | The synthetic $1,800 allowance less $300 payoff gave $1,500 equity. A manager reopened the sold deal for correction, changed the payoff to $400 and reconfirmed $1,400 equity. Both signed packet versions were exported and unpacked. Version 1 retained the original bytes. Version 2 contained the corrected document. A linked accounting task carries the figures for reconciliation. External payoff and posting require source confirmation. |
| E7 | Assigned Dispatch follow-ups from completed sales, test drive and delivery appointments. | Persisted appointment completion, replay, reassignment and completion removed the work from the queue and preserved an unrelated manual task. |
| E8 | Manager scorecard with scoped drill-downs, event dates, sale, delivery, readiness and exception measures. | Same-vehicle/different-stock-cycle fixture and coordinator denial passed. Reporting weeks start Monday in the store timezone. |
| E9 | Editable internal handoff drafted from the authorized deal, next action, payment and custody facts. | Generated within the application from existing records. Staff review before copying. Time saved and usability await the owner walkthrough. |

Production decisions and rollback procedures are in [11. Acceptance testing and production pilot](11-acceptance-and-pilot.md). Disabling the entry preserves source transactions. The observation stage requires an enforced read-only design and a separate verification before activation.

## Integrated verification

The native launcher compiled the frozen local checkout with the production webpack configuration. Signed-in requests opened Retail Today, the persisted workbench and manager scorecard against a freshly migrated and seeded PostgreSQL database. The coordinator received restricted access to the scorecard. The shared-edit check saved price and rebate as Avery, reopened the values as Morgan and rejected a stale revision. The full TypeScript check passed. Focused lint and independent code review covered the changed workflow. All 18 CRM Next page regression tests passed on the synthetic database.

The native launcher also checks a unique marker on the seeded sale before reporting readiness. Its disposable verification mode saves a price as the coordinator, reads it back as the manager and checks the conflict response for a repeated stale save.

Standalone Edge automation stopped during browser startup on this host. Keep rendering, tab order, copy-to-clipboard and actual user timings open for the owner walkthrough. Session-specific loopback addresses can differ between the test runner and the desktop. The native launcher prints a checked URL for the local session.