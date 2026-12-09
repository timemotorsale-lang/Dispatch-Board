# 01. Dealership platform workspace boundaries

**Time Motor Sales · Draft for review · December 5, 2026**  
**Planning branch:** `codex/retail-dms` · **Evidence baseline:** `9c8c0551`

## Decision for review

Build one dealership platform with three separately navigable workspaces. Start with Retail DMS as a standalone staff experience inside the current application. Keep shared authentication, record IDs, server policies and data stores. Back Office and Dispatch Board retain their current entry points. Do not split services or databases for this phase.

**Reuse before rebuilding.** Eli and Ancilla report that they already ran sales workflows successfully from different entry points in the existing app. Carry those working capabilities into Retail DMS by reusing their actions, permissions and records. This is a workspace reorganization, not a data migration or a second sales engine. A genuinely missing capability is a separately scoped decision after the team documents the gap.

The [current-to-target route map](02-current-to-target-route-map.md) identifies what is already present. The [first implementation plan](03-first-implementation-plan.md) defines what to test before opting staff in. Neither this document nor code presence establishes production readiness.

The [product and delivery blueprint](05-product-and-delivery-blueprint.md) applies these boundaries to the next Retail DMS enhancement. Version 2.0 begins with E0 mapping of authorities and permissions. E1 then proves a cash sale across the existing records and actions before adding new staff screens.

## Workspace responsibilities

| Workspace | Staff use it to | Boundary |
| --- | --- | --- |
| **Retail DMS** | Acquire and prepare vehicles, work with customers, manage deals, prepare paperwork and record delivery. | Inventory and customer services own those records. Deal and document services own commercial and paperwork states. Recon, Inventory Workbook and BHPH Collections are linked modules with their own access rules. |
| **Back Office** | Reconcile accounting, manage dealership obligations, renewals, legal records and employee administration. | Controls ledger posting and reconciliation, obligation status and restricted records. May reference operational evidence without owning the source event. The current [accounting rollout plan](../ACCOUNTING_CONSOLE_ROLLOUT.md) keeps Wave authoritative through shadow validation. |
| **Dispatch Board** | Assign work, set deadlines, track blockers and review handoffs. | Owns task state and assignment. A task links to the underlying vehicle, deal or obligation. Checking off a task does not substitute for an authorized domain transition. |

## Product foundation and optional modules

- **Base Retail DMS.** Core inventory lookup and readiness, customer and lead basics, deal execution, routine paperwork and document capture, and recording actual delivery. Ordinary sales should not require buying or enabling another module. Keep sales forms compact and readable. Show what is known, what still needs attention and the next available action.
- **Optional modules.** Package existing capabilities where they add depth beyond the base sale: advanced CRM and appointments, Inventory Workbook, Website, Time Card, BHPH Collections, Vendor, Recon, Repair Shop DMS (diagnostics and mechanical/bodywork labor guides), and advanced scanning/document management. Treat this list as packaging candidates, not final tiers or prices. Hiding an optional module should not remove access to authorized historical records or disable basic sales paperwork.
- **Commercial direction.** Design for more than Time Motor Sales without building billing or self-service onboarding in the first slice. Avoid hard-coding dealership identity, location, forms, permissions or enabled modules. Preserve existing organization, store and record checks. Before external rollout, separately verify dealer isolation for records, documents, search and exports as well as configurations and module permissions. The internal pilot is not proof of commercial readiness.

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
- Eli and Ancilla are the first testers. Time Motor Sales wants cross-trained staff to handle routine sales, paperwork, key handoff and delivery recording, with mechanic-only accounts normally outside that workflow. Model this as assignable capabilities, not fixed job titles. Keep exceptions and approvals independently controlled. Verify existing grants with test accounts rather than widening production permissions from the preview.
- Preserve unchanged login defaults, legacy navigation, deep links and open work. Maintain an explicit path back to the existing interface. No schema change, record backfill, provider cutover or new automation in the first slice.

## Decisions still open

- Which existing Deals destination should be primary for the pilot roles if CRM Next is unavailable? The route map gives the leading candidate and the fallback boundary.
- Which current source workflow can confirm actual cash-retail delivery after paperwork review? Do not assume a generic deal status or the loaner handoff solves this.
- Eli and Ancilla are confirmed as first testers. Confirm the store and exact existing grants before requesting any live rollout. Decide commercial tier contents and pricing separately.

**Reference:** [Platform Target Map v1.0](https://chatgpt.com/library?file_id=libfile_fde3_f-8a1cbe64b1ec819191223fb3fcfffc0a_c348bfe89d04819188b2b0854f26db9e&account_id=personal), [platform architecture](../ARCHITECTURE.md) and [shared deal continuity](../shared-deal-continuity-review.md).
