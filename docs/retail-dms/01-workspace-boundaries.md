# 01. Dealership platform workspace boundaries

**Time Motor Sales · Draft for review · December 5, 2026**  
**Planning branch:** `codex/retail-dms` · **Evidence baseline:** `9c8c0551`

## Decision for review

Build one dealership platform with three separately navigable workspaces. Start with Retail DMS as a standalone staff experience inside the current application. Keep shared authentication, record IDs, server policies and data stores. Back Office and Dispatch Board retain their current entry points. Do not split services or databases for this phase.

The [current-to-target route map](02-current-to-target-route-map.md) identifies what is already present. The [first implementation plan](03-first-implementation-plan.md) defines what to test before opting staff in. Neither this document nor code presence establishes production readiness.

## Workspace responsibilities

| Workspace | Staff use it to | Boundary |
| --- | --- | --- |
| **Retail DMS** | Acquire and prepare vehicles, work with customers, manage deals, prepare paperwork and record delivery. | Inventory and customer services own those records. Deal and document services own commercial and paperwork states. Recon, Inventory Workbook and BHPH Collections are linked modules with their own access rules. |
| **Back Office** | Reconcile accounting, manage dealership obligations, renewals, legal records and employee administration. | Controls ledger posting and reconciliation, obligation status and restricted records. May reference operational evidence without owning the source event. The current [accounting rollout plan](../ACCOUNTING_CONSOLE_ROLLOUT.md) keeps Wave authoritative through shadow validation. |
| **Dispatch Board** | Assign work, set deadlines, track blockers and review handoffs. | Owns task state and assignment. A task links to the underlying vehicle, deal or obligation. Checking off a task does not substitute for an authorized domain transition. |

## Record ownership and handoffs

| Fact | Authority inside the platform | Handoff rule |
| --- | --- | --- |
| Vehicle identity, inventory cycle, readiness | Vehicle Registry and Inventory. A canonical vehicle ID and a stock or inventory-cycle ID are distinct. Recon and QC own repair and inspection evidence. | Carry the existing vehicle and inventory-unit references. Retail displays readiness from the responsible workflow. Do not infer approval from a completed task or a repair invoice. |
| Customer identity | Existing customer service and its authorization rules. Customer 360 is a view of the record. | Carry the customer ID. Do not reconcile or merge by display name. Apply the existing duplicate-selection rules. |
| Deal, paperwork and delivery | The existing deal path owns deal state. Sales Documents owns packet versions and review evidence. The applicable inventory/commercial workflow governs release or delivery. | Retain the source deal, customer, vehicle and jacket references. Agreement reached, paperwork finalized, funds verified and actual delivery are separate facts. Trace the exact cash-retail delivery transition before declaring it supported. |
| BHPH and accounting | Collections owns servicing activity and its sourced balance view. Accounting owns ledger and bank reconciliation. | Preserve the balance's source and as-of date. A collection action or recorded receipt is not a general-ledger entry or proof that money settled. DealerCenter remains authoritative for unproven steps and sourced balances during the pilot. |
| Assignments and approvals | Dispatch owns task assignment. The source workflow owns its decision and evidence. | A handoff should carry the source reference and direct the responsible person to the authorized action. Do not add new task generation in the first slice. |

## Access and rollout rules

- Use the same organization, store, record and action checks as the destination screens. The Retail entry gate controls workspace availability, not data access or write authority. Being a pilot user does not grant any extra business permission.
- Start with a small opt-in group. Sales/front desk, inventory/recon and management can have different links and actions on the same records. Verify the actual entitlements with test accounts rather than assigning new production roles for the preview.
- Preserve unchanged login defaults, legacy navigation, deep links and open work. Maintain an explicit path back to the existing interface. No schema change, record backfill, provider cutover or new automation in the first slice.

## Decisions still open

- Which existing Deals destination should be primary for the pilot roles if CRM Next is unavailable? The route map gives the leading candidate and the fallback boundary.
- Which current source workflow can confirm actual cash-retail delivery after paperwork review? Do not assume a generic deal status or the loaner handoff solves this.
- Which store and roles will pilot the workspace? Confirm those before requesting any live rollout.

**Reference:** [Platform Target Map v1.0](https://chatgpt.com/library?file_id=libfile_fde3_f-8a1cbe64b1ec819191223fb3fcfffc0a_c348bfe89d04819188b2b0854f26db9e&account_id=personal), [platform architecture](../ARCHITECTURE.md) and [shared deal continuity](../shared-deal-continuity-review.md).
