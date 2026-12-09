# 06. Transaction identity and data ownership

E0 deliverable for [Blueprint v2.0](05-product-and-delivery-blueprint.md). This is a trace specification. Verify every relationship against the checkout before relying on it.

| Record | Authority and matching rule | Evidence to collect |
| --- | --- | --- |
| Buyer and optional opportunity | CRM customer ID and, if linked, opportunity ID | Open the same buyer from Customer 360. A walk-in needs no invented lead. |
| Vehicle and stock cycle | Vehicle Registry ID plus Inventory unit ID | Test the same VIN in two stock cycles. Exclude the prior unit. |
| Transaction | Existing saved deal draft ID | Record the start response and the IDs reopened from Customer and Deals. Never select by most recent timestamp alone. |
| Jacket and signed terms | Sales Documents jacket ID, packet version and corresponding terms revision | Identify exactly one active jacket for the test sale. Retain superseded and signed evidence. |
| Funds | Trace the approved payment source and its transaction reference | Identify what proves amount, verification, verifier and time. A packet declaration alone proves none of the clearing steps. |
| Sale and custody | Deal sold state plus Inventory sale authorization and delivery event | Trace the reservation or sale reference to the exact saved deal and unit. Verify the link is validated, including a mismatched reference test. |
| Post-sale | Filing, accounting, servicing and obligation records | Keep each source ID, state, effective time and reconciliation reference separate. |

## E0 evidence sheet

For each row capture revision and local changes, organization/store, actual route, service and field names, read and write permissions, join path, version, failure behavior, evidence location and responsible owner. Mark each finding source-confirmed, runtime-confirmed, unknown or missing. Start with the [preview trace](04-preview-and-pilot.md#source-trace).

Inventory starts with a vehicle reference. Customer can reopen a draft. Neither proves that a delivery event belongs to the same deal. Test a competing draft and a mismatched buyer. If ambiguous, present authorized candidates for explicit selection or report the unresolved link. Never silently join by VIN, name, price or free text.

E0 can close with a documented unknown assigned to a specific E1 test. A missing business rule, schema relationship or permission needs a scoped decision before changing it. E1 stays open without proof.
