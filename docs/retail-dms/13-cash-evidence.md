# Cash sale record trace and pilot decision

## Scope and reproducibility

The baseline is commit 0a123730 with the local Retail DMS changes. The evidence below covers an ordinary synthetic cash sale in Minneapolis. The preview also has uncommitted navigation, feature-gate and fixture changes. The numbered acceptance cases live in [the blueprint](05-product-and-delivery-blueprint.md#e1-walkthrough-and-acceptance).

The integration test uses a fresh buyer, vehicle, stock cycle and deal identifier on each run. Synthetic users Morgan (Eli's manager role), Avery (Ancilla's front-desk role) and Riley (the separate Inventory Manager control) are read from the development seed. The scoped test checks the dedicated loopback database, port 55487, database name dispatch_retail_cash_proof, schema public and RUN_RETAIL_CASH_PROOF=1 before writing. See [the executable fixture](../../src/tests/integration/retail-cash-handoffs.test.ts).

## E0 identity and authority map

| Source fact | Join, access and normal entry | Failure or recovery |
| --- | --- | --- |
| Buyer and lead | Inventory enters the retail Deal Desk with the selected canonical vehicle. CRM customer selection resolves Customer.id. Opportunity is optional. A customer detail page opens saved work by draft ID. The Retail Workbench can also show both named pilot accounts an eligible cash draft with exact canonical identity. | Resolve customer access in Customer 360. Front desk may edit the shared cash worksheet and preserve the owner. The source ownership-transfer action remains available to authorized staff. |
| Saved terms and vehicle | POST /api/crm/v1/deal-drafts calls saveDealDeskDraft. A shared identity persists DealWorkflowContext.draftId, customerId, vehicleId and inventoryUnitId. Draft revision governs competing edits. | Display the saved deal after reload. Ambiguous vehicle or missing stock-cycle evidence prevents a custody claim. DealWorkflowContext.organizationId identifies the operational organization. DealDeskDraft.organizationId follows the configured document organization. |
| Paperwork | Sales Documents links the selected pathway jacket through draft.snapshot.jackets or an unambiguous matching reference. Jacket.packetId joins the signed upload and review history. | A conflicting, mismatched or unavailable packet fails before money can be assigned. Never select the first of multiple packets. Generated paperwork, signed upload and actual delivery have independent evidence. |
| Verified money | PATCH /api/crm/v1/deal-drafts with DEAL_FINANCIAL requires a manager and the selected jacket, deal/jacket revisions, confirmed evidence, amount, reference, date and reason. DocumentLibraryAuditEvent records the deal subject, packet ID, actor and time. Reversals reference the original activity. | Proof establishes staff verification. Bank settlement requires its own source. The cash worksheet, a customer deposit and a repair deposit each have different scopes. |
| Inventory sale authorization | /vehicles/retail-completion submits REQUEST_SALE_AUTHORIZATION followed by AUTHORIZE_SALE through /api/retail-completions/[id]/commands. Both require INVENTORY_RELEASE_MANAGE at the unit location. The requester and approver differ. Inventory checks current price, merchandising version, title version and frontline status. | Front desk membership alone confers no release capability. An expired or released reservation remains historical evidence. It cannot bind a subsequent sale when the unit is available. |
| Actual delivery | COMPLETE_DELIVERY requires SOLD_AWAITING_DELIVERY, release capability, observed time, recipient, location and handoff evidence. The Workbench corroborates the authenticated viewer's permitted CRM customer, saved draft, Inventory unit, site and vehicle against the approved deal/customer references and the subsequent custody event for that sale cycle. | A reused unit, different draft, mismatched buyer or missing handoff cannot establish delivery. Preserve earlier handoff time and identify a requested or approved unwind independently. |
| Title and accounting | Document completion and a title milestone can report staff review. Filing acceptance and bank reconciliation each need their own authorized provider or posting record. | Keep unavailable fields explicit until their source returns evidence. |

Source code for these checks lives in [Deal Desk](../../src/server/sales-documents/deal-drafts.ts), [shared identities](../../src/server/deal-continuity/service.ts), [dashboard operations](../../src/server/sales-documents/dashboard-operations.ts), [paperwork matching](../../src/server/sales-documents/sold-paperwork-packet.ts), [retail completion](../../src/server/inventory-retail-completion/service.ts) and [Workbench custody history](../../src/server/retail-dms/cash-delivery.ts).

## E1 engineering decisions

The active cash jacket now takes precedence over alternate and historical packet references for dashboard operations. The existing sale and financial services continue to own their writes. A released reservation no longer blocks a different buyer's sale, and cancelling a new sale request restores only a current matching hold. The authorization and cancellation command signatures use stable request fields across retries. Source events retain the observed transition time.

The custody projection reads authorized, site-scoped events in reverse version order and partitions them by sale authorization. The UI can preserve the original handoff and disclose any later unwind. Existing Inventory accepts manual external deal and customer references. Only exact corroboration to the saved native draft, active unit identity and persisted authorization/custody events counts toward a native deal.

## Approved two-person cash editing

The local Retail Workbench uses GET and PATCH /api/retail/cash-terms/[draftId]. Shared visibility requires the pilot and shared terms switches, CRM Next, two distinct named accounts with current store access, the retail cash preset and a canonical buyer, vehicle and unit at that store. Each staff member must qualify for CRM access to the buyer. The accepted edit fields are selling price, accessories, rebate, trade allowance and payoff, document fee and registration fee. A revision check and immutable actor history accompany the edit. Lifecycle, identity, receipt, verified funds, custody, signing and title each keep their source-specific controls. A prepared packet advances its revision along with the draft so a concurrent submission using prior terms must refresh.

## Isolated acceptance results

| Case | Result and evidence |
| --- | --- |
| Saved identity and owner | Passed at service and database level. A synthetic manager saves a deal with existing shared buyer, vehicle and concrete unit. A second active pilot editor changes price to $5,100 and rebate to $100. Both see the new revision and the same original owner. |
| Access and concurrency | Passed. Non-pilot, off-switch, wrong site and expired membership deny shared access. A changed owner field is rejected and a stale revision fails. Prior terms and editor identity persist in history. |
| Return to the source editor | Passed. Independent of shared editing, the source manager transfers the draft to a coordinator with customer access. Customer's saved deals includes the same ID. She opens operations and marks the deal sold. |
| Packet and verified funds | Passed. Re-preparation yields the same jacket. Staff upload a synthetic signed PDF and see it after a fresh read. The manager verifies one $5,000 Zelle receipt. Wrong packet, unsupported receipt method, missing confirmation and unauthorized verifier are rejected. Retry leaves one receipt with its original packet, amount, reference and actor. |
| Sale authorization and handoff | Passed using the separate existing Inventory Manager control. Released prior reservation does not bind the buyer. Self-approval, changed price and front-desk approval are denied. Omitting paperwork creates a hold. Authorized recovery, observed custody, persisted actor and time, and retry produce one delivery event. A competing draft on that same unit cannot reuse the handoff. |
| Unwind and sale cycles | Passed in the history tests. The first buyer's historical delivery remains visible through unwind and later resale. The new deal cannot inherit it. |
| Visible browser behavior and human timing | The checks here use real application services and persisted PostgreSQL rows. Use the main roadmap evidence for browser coverage. Owner timings require Eli and Ancilla's walkthrough. |

The focused run covers five suites, including the guarded PostgreSQL transaction test and the existing cash packet, sale lifecycle domain and financial-operation regression checks. Seeded Inventory readiness and the disabled rollout check in the isolated state-machine subcase are test setup. Production permission and configuration must be assessed separately.

## Owner decision

The two named pilot roles can perform their ordinary work and transfer a cash draft. Two independent actors with release authority are required for Inventory sale authorization. The existing Inventory Manager control supplies a positive third-person test. Eli must decide whether to use the current inventory approval workflow, change the pilot participant scope, or commission a separately reviewed policy change before a live transaction pilot. The owner walkthrough and timed comparison remain open.
