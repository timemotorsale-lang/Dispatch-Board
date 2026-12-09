# 05. Retail DMS product and delivery blueprint v2.0

**Adopted by Eli on December 8, 2026** for planning on codex/retail-dms. This revision supersedes the four-stage enhancement plan at f53b7863. Original R milestones still describe workspace rollout. Use the E numbers below for new work.

Adoption sets direction. Implementation, release and pilot activation remain separate decisions. E0 is the first work package. No milestone is marked complete by this document.

## Implementation references

- [06. Transaction identity and data ownership](06-transaction-identity.md)
- [07. Business rules and approval matrix](07-business-rules.md)
- [08. Workflow, exceptions and recovery](08-exceptions-and-recovery.md)
- [09. User experience and navigation](09-user-experience.md)
- [10. Financial and management intelligence](10-management-intelligence.md)
- [11. Acceptance testing and production pilot](11-acceptance-and-pilot.md)
- [Master implementation prompt](12-master-implementation-prompt.md)

## Product outcome

Make Retail DMS the easiest place to finish a sale. Eli can start a deal from a vehicle and Ancilla can resume it from the customer's record. Both can see the latest verified state, the person responsible for the next step, and the action they are allowed to take. Neither should have to rekey a buyer, vehicle, or agreed terms just to change workspaces.

The current local preview is a set of entry points to existing tools, not a new sales engine. The [preview source trace](04-preview-and-pilot.md#source-trace) establishes that cash paperwork and physical delivery actions exist separately. It does **not** establish that they complete on the same saved transaction. Prove or pinpoint that handoff before expanding the console. A loading page, rendered link, or mocked write is not proof of a completed sale.

## Two proposed staff screens

| Surface | Visible by default | One level deeper |
| --- | --- | --- |
| **Retail Today** | **My next actions**, **Needs a decision** for authorized managers, and the existing **Inventory**, **Customers**, **Deals**, and **Paperwork** destinations. Each work row shows the record, blocker or next action, accountable person or role, and due date if known. | Filter by role or exception. Open the exact record and relevant action, keeping the existing permission check. Show other consoles as links when they own the work. |
| **Deal Workbench** | Buyer, vehicle, current agreed terms, owner, key deal facts, and the next authorized action. Show one primary action for the current step. If blocked, say what is missing, who can resolve it, and where they can act. | Versions and signed evidence, approved corrections, event history, and additional terms relevant to the selected deal path. Keep the existing editors and document tools where they already work. |

Example Today row for a synthetic deal:

> Stock SYN-2418 | Signed packet on file | Funds unverified | Authorized verifier needed | Review evidence

Keep the existing workspace entry, default landing choices, and bookmarks. On mobile, show the record, blocker, owner, and action before secondary details. Make status readable without relying on color. Do not display a button as available when the current user cannot perform the action. If someone else must act, show the handoff rather than offering a shortcut around it. Design only these two retail screens before deciding whether to add any more navigation.

### How the two screens work together

Deal Workbench presents **Deal 360**, a single view of the saved transaction through correction or closure. Reveal deal structure, costs, approvals, documents, delivery, title, accounting, promises and history only when relevant and permitted. Retail Today groups work by accountable owner. The manager decision queue links to source approvals. Executive measures belong in Command Center. Preserve separate specialist workspaces.

## Architecture and ownership

Reuse the shared identity, authentication, source records, and existing business actions. Retail DMS reads status and directs authorized staff to the next action. It does not become another CRM, ledger, servicing system, or source of inventory truth. A link or queue is not permission to change the underlying record. The source action must still enforce its existing organization, store, record, and action checks.

| Fact | Existing authority or pilot boundary | What Retail DMS must preserve |
| --- | --- | --- |
| Buyer and lead context | Customer service and CRM own the customer and opportunity. | Use their identifiers when available. Do not infer customer identity by name or require an opportunity for a valid walk-in sale. |
| Vehicle and sellability | Vehicle Registry owns vehicle identity. Inventory owns the unit or stock cycle. Recon and QC own their readiness evidence. | Keep canonical vehicle and inventory-unit IDs distinct. Show the current readiness evidence without deriving it from a completed Dispatch task. |
| Agreed terms and sold state | The existing deal workflow owns both. | Keep one saved deal ID. Do not use the opportunity, vehicle, or jacket ID as the deal ID. Preserve deliberate staff edits and the agreed terms that correspond to the signed version. |
| Packet and signature evidence | Sales Documents owns the active jacket, packet versions, and review history. | Reopen the same active jacket and preserve earlier and signed versions. Packet generated, signature evidence received, and paperwork reviewed can be different facts. |
| Funds and settlement | The approved receipt or payment source owns its evidence. Accounting owns ledger posting and reconciliation. The exact pilot evidence and verifier must be traced before relying on them. | A quote, posted receipt, verified funds, bank settlement, and ledger posting are not interchangeable. Show only the fact established by the source. If unknown, say unverified or unavailable. |
| Physical delivery | The existing release or custody action is the candidate authority. Same-transaction linkage remains unverified. | A delivery record must point back to the correct deal and vehicle, and show the actual actor and time. Marking sold or closing paperwork must not imply key handoff. |
| Title and post-sale work | Title and registration evidence belongs to the existing filing workflow or provider. Collections owns servicing activity, not the ledger. | Keep submission separate from acceptance and show exceptions separately. Show servicing balances with their source and as-of time. A missing or stale import is not a zero balance. |

Represent agreement, signature, verified funds, delivery, and title as separate facts, not a single status ladder. The source workflow governs which evidence is a prerequisite for an action. Do not invent a new release override or require title completion before delivery unless that rule already governs the selected path. If an authorized correction is needed after signing, preserve the signed history and follow the source workflow's correction process.

## Enhancement milestones

These enhancement milestones use **E** numbers to distinguish them from the original preview and rollout **R** milestones in the [first implementation plan](03-first-implementation-plan.md#milestones).

| Milestone | Scope | Exit evidence |
| --- | --- | --- |
| **E0. Map the transaction** | Trace existing identifiers, permissions, action owners, failure paths and evidence for one store. | Produce the E0 evidence sheet in 06 and role matrix in 07. Identify every open question, its owner and the test or decision needed. |
| **E1. Prove a cash sale** | Start in Inventory, resume from Customer, review paperwork, verify funds and trace custody on one synthetic sale without trade or financing. | Pass the walkthrough below with persisted evidence including positive funds evidence and independent approval. A missing authority keeps E1 open. |
| **E2. Retail Today and Deal Workbench** | Deliver the two screens with Deal 360, authorized next actions and manager decisions. | Compare both testers against the E1 baseline and targets in 09. Verify keyboard, mobile and existing paths. |
| **E3. Inventory intelligence** | Show readiness, aging, recon cost exposure and disposition reviews. | Reconcile the clocks and thresholds in 10 to sample units including a return to recon. |
| **E4. Financial intelligence** | Show projected and realized gross, discounts, approval evidence and reconciliation. | Recalculate a known deal and an incomplete one. Verify restricted fields and changed-price approval behavior. |
| **E5. Documents and after-sale** | Connect document requirements, title, we-owe, service, complaints and servicing exceptions. | Trace a rejected filing and an outstanding promise through correction and closure without losing earlier evidence. |
| **E6. Advanced structures** | Select one of trade-in, outside finance, BHPH or true lease per approved increment. | Verify that path's calculations, disclosures, permissions, reversals and handoffs independently before expanding. |
| **E7. Automation** | Reuse Dispatch for assignments, reminders and escalation under approved rules. | Demonstrate replay, reassignment and resolution without duplicates or stale work. |
| **E8. Executive intelligence** | Connect Command Center measures to scoped source records. | Reconcile counts, amounts and reporting periods against 10. Verify manager-only visibility. |
| **E9. Integrations and AI** | Select one justified provider or assistive feature based on observed friction. | Confirm data rights, privacy, human review, failure recovery, cost and measurable benefit before adoption. |

The former E3 splits across E3 through E5. Former E4 candidates move to E6 and E9. Each increment requires evidence and a scope decision. Address critical safety gaps at discovery regardless of milestone.

Do not replace DealerCenter balances, Wave reconciliation, or provider workflows as part of E1. No new database, second sales engine, schema migration, backfill, lender network, AI dashboard, or new external integration is in E1. If tracing exposes a genuinely missing business action or permission, bring back the exact proposed change for a scope decision.

## E1 walkthrough and acceptance

Use an isolated test database and synthetic data. Do not use production credentials, perform a real payment or title filing, or send customer communications. Use Eli and Ancilla's representative test roles and existing capabilities. Include a user who lacks release authority and a non-pilot control as relevant.

| Test | Observable result |
| --- | --- |
| **Start and resume** | Start from an eligible Inventory vehicle as Eli. From Customer as Ancilla, resume the existing linked deal instead of starting another. Reopen from the deal list and verify the same saved deal, buyer, vehicle, and stock-cycle references. Use the existing selection path if context is missing. |
| **Missing document** | Leave an applicable required item incomplete. The relevant action identifies what evidence is missing and who can resolve it. A blocked attempt does not advance the underlying state or create a new jacket. Reopen and verify the original evidence remains. |
| **Funds not verified** | Record only the evidence needed to prove the unverified case. The deal does not present funds as verified or settled. Observe how the existing release rule treats that condition. If staff cannot tell who can verify funds, or the source rule is unclear, record the gap instead of inventing an approval or block. |
| **Verified funds** | Use the approved synthetic evidence source and permitted verifier. Confirm amount, deal reference, actor and time after reload. Verify a wrong-deal reference cannot satisfy this check. Do not infer settlement. |
| **Independent approval** | Deny self-approval. Verify a distinct authorized actor approves the exact requested version. Check that changed terms cannot silently reuse approval. |
| **Signed but not delivered** | Save or link the synthetic signed evidence on the active jacket. Reopen from the customer and the deal. The paperwork fact is visible and delivery is still not recorded. |
| **Physical handoff** | Attempt the action as a user without release authority and verify denial without a state change. Then use the authorized existing action on the correct vehicle. Reopen and confirm the actor, actual time, vehicle, and link to the same saved deal. A title submission is not simulated by the handoff. |
| **Interrupted or repeated action** | Retry the same authorized action or reopen after an interrupted request. Verify the saved result or actionable error and no duplicate deal, jacket, delivery, or financial posting. Earlier evidence and intentional edits remain intact. |

Capture the checkout revision, environment, roles, fixture IDs and actual routes used, record counts before and after, expected and observed outcomes, and what was rendered versus what persisted. Record each case as **Passed**, **Failed**, or **Not run**. For an unresolved case, record the first broken or unknown link and the role or system that owns it. A navigation smoke test is useful, but it cannot substitute for this record trace.

Record the baseline time to resume a deal, fields re-entered, unnecessary workspace switches, and whether each tester could identify the blocker and owner without verbal help. Use those observations to choose E2 targets. Do not declare a speed improvement without a comparable before-and-after walkthrough.

## Decision and release boundaries

- **Next decision** is authorization to perform E0. Review its findings before commissioning E1.
- **After E1:** review the evidence before choosing the E2 design. If a critical record link cannot be proven, keep the navigation preview separate from approval to use it for live deals.
- **Production:** the [preview and pilot controls](04-preview-and-pilot.md#governed-pilot-switch) and [Enterprise Refinement Standard](../ENTERPRISE_REFINEMENT_STANDARD.md) still apply. Deployment with the switch off, observation and controlled transactions each require separate approval under 11. Start any approved pilot with Eli and Ancilla only. Keep legacy paths available, and preserve source records if rollout is turned off.

## Existing planning references

- [Workspace boundaries and source authorities](01-workspace-boundaries.md)
- [Current-to-target route map](02-current-to-target-route-map.md)
- [First implementation and rollout plan](03-first-implementation-plan.md)
- [Local preview and pilot evidence](04-preview-and-pilot.md)
- [Cash-retail packet workflow](../CASH_RETAIL_SALE_PACKET.md) and [Inventory Retail Completion](../inventory/R6_RETAIL_COMPLETION_IMPLEMENTATION.md)
