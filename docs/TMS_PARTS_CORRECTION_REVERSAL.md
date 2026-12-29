# TMS Shop & Recon — Parts correction and reversal

Status: implementation candidate; review before commit or production release.

## Operational policy

Use a compact per-record Actions menu. Edit an uncommitted record only where its identity and dependencies can be proven. Once a receipt or custody event exists, preserve the original transaction and append a linked compensation; never delete evidence. A mistaken entry is not a physical supplier return, a supplier cancellation, a credit, or a payment. Staff record the reason and manager approval for stock/outcome reversals. All authorization, store, rollout and inventory count safeguards still apply.

| Stage | Supported correction | Guardrail |
| --- | --- | --- |
| Needed parts | Edit, cancel or restore an eligible unallocated need | No silent mutation of an allocated or committed demand |
| Parts Search Workbook | Revise or withdraw eligible quote; keep earlier versions | Superseded quote cannot be checked out |
| Purchase | Existing eligible clerical details and purchase cancellation | Issued orders require supplier confirmation; received history remains protected |
| Receiving | Manager reverses ordinary unused dealership receipt with exact stock and valuation proof | Original receipt immutable, except one-time marker validated against compensating entries; restore outstanding PO amounts/quantities |
| Use | Manager reverses eligible receipt-linked installation through stock plus custody compensation | No consumed reservation, progressed repair, changed valuation, or impaired readiness |
| Return | Manager cancels unshipped, uncredited receipt-linked return | Keep original case and audit record; no supplier credit or stock movement invented |

## Accounting boundary

The stock corrections follow the enterprise compensating-entry principle. A normal receipt does not by itself create an accounting journal. Receipt reversal does not reverse a posted payable, payment, or customer invoice. Matching financial or invoice evidence requires governed accounting reconciliation. Use Accounting review for posted financial entries; the existing accounting reversal process remains independent. An exact receipt-to-posted-journal link and corresponding controlled financial correction are not part of this candidate.

## Acceptance before deployment

- Verify edit/cancel/restore and quote revise/withdraw on an isolated schema; old quote cannot be purchased.
- Verify receipt reversal is atomic and cannot delete or rewrite original receipt contents, exact ledger compensation, restored PO remainder and correct re-receipt, duplicate request safety, non-manager refusal, and no direct marker write.
- Verify installation compensation and unchanged readiness, unshipped return cancellation and subsequent valid return, role/store isolation, history remains visible.
- Browser review and full release CI before deploying; test manual accessibility and cross-browser as appropriate.

## Deliberate exclusions

Direct vendor delivery, damage, cost discrepancies other than an unresolved short receipt, mixed/allocated inventory, later stock activity (including a prior compensated installation/return), shipped or credited returns, financial/release/QC history, and historical ambiguous transactions need further governed reconciliation. The implementation fails closed rather than fabricate evidence or misstate inventory/cost. No production data is changed during review.
