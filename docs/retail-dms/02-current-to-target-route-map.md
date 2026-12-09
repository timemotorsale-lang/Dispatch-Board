# 02. Retail DMS current-to-target route map

**Time Motor Sales · Draft for review · December 5, 2026**  
**Planning branch:** `codex/retail-dms` · **Source inspected:** `9c8c0551`

## Preserve the working entry points

Eli and Ancilla report successful sales workflow use from different entry points. Preserve Customer, Deal, Inventory and Lead as entry points in the reorganized DMS. That feedback supports reuse. It does not yet record which URLs, roles, deal types or delivery states were exercised. Capture those details in the route trace before changing navigation.

## Staff navigation proposal

Add a home at the proposed `/retail` route with four primary links: **Inventory**, **Customers**, **Deals**, and **Paperwork**. In the first slice they open existing destinations, with a way back to Retail DMS. Do not copy the destination pages, replace old URLs, or set a new default landing page. Consistent Retail navigation across destination screens is desirable, provided it can be added for the opted-in context without changing how existing bookmarks behave.

| Retail entry | Existing sources | First-slice choice and decision check |
| --- | --- | --- |
| **Inventory** | `/vehicles/inventory/units`, `/vehicles/inventory`, `/vehicles/control-tower`, and `/vehicles/[id]/workbench` | Prefer the active unit list as the landing point for stock lookup. Keep Lifecycle and Control Tower as separate inventory tools for stage work and exceptions. Verify the detail links' expected IDs and that a seller can select an eligible vehicle without needing recon or inventory write access. |
| **Customers** | `/crm-next/customers`, `/crm-next/customers/[customerId]`, `/customers`, and `/crm` | Prefer the CRM Next list and Customer 360 for eligible actors. The legacy `/customers/[customerId]` and `/customers/customer-360` paths already redirect to CRM Next, so they are not independent fallbacks. Preserve the existing `/customers` landing and the separately gated `/crm` experience. |
| **Deals** | `/crm-next/deals`, `/crm-next/deals/start`, and `/sales` | Prefer the existing CRM Next Deals list and Start Deal for the cash-retail pilot when authorized. The start route accepts customer/vehicle context and checks existing deal capabilities. Keep `/sales` for its current Sales Console functions. Do not treat it as an interchangeable deal editor until the same saved deal and permitted actions are proven there. |
| **Leads** | CRM Next pipeline at `/crm-next/pipeline` and the existing sales lead surface | Keep starting or continuing from a lead. Reuse its existing deal link or authorized conversion where verified. Preserve linked customer and vehicle context when present. An unlinked lead must not invent either record or silently create a second deal. |
| **Paperwork** | `/sales-documents` and its existing deal-linked jacket and review paths | Use the existing workspace and deal-specific document links. Preserve the current jacket, saved PDF versions and exception authority. Do not start a second sale or jacket just to reopen paperwork. |
| **Optional tools** | `/vehicles/recon-repair-advisor`, `/vehicles/repair-workbench`, `/vehicles/coo-workbook`, `/collections` | Show each only when the destination is available to the actor under existing rules. Carry vehicle, repair order or customer context only through supported links. No new Collections outreach or eligibility changes. |
| **Outside Retail** | `/legal-accounting/accounting`, `/board`, `/my-tasks`, `/manager-review` | Keep in Back Office or Dispatch. Link across when needed for an authorized action. Do not expose a privileged document, account or approval via a navigation shortcut. |

During E0, map each route to its authoritative identifiers and permissions using the [identity specification](06-transaction-identity.md). Then use the [E1 walkthrough](05-product-and-delivery-blueprint.md#e1-walkthrough-and-acceptance) to verify these routes against one isolated cash transaction. The [preview source trace](04-preview-and-pilot.md#source-trace) distinguishes links found in code from handoffs still requiring runtime proof.

## How to resolve overlap before coding

1. Capture a known working route and action from Customer, Deal, Inventory and Lead. For each, note what context carries forward, what can be missing, where a matching deal is offered, and how staff get back. Record the lead or opportunity, customer, canonical vehicle, inventory unit, saved deal and jacket references where applicable. Verify the same saved deal can be reopened from each relevant linked entry without duplicate records. Do not equate lead/opportunity, deal and jacket IDs.
2. Confirm both the read and write authorization for each actor. CRM Next can be gated, `/crm` has its own review access, and Sales Documents performs separate document and exception checks. When a preferred route is unavailable, show the existing permitted destination if one is proven for that task. Otherwise explain the restriction and retain the current workflow. Do not silently send the user into a second deal flow.
3. Keep forms focused on the current action. Carry supported values forward without overwriting deliberate staff edits. Show the saved or blocked status and next action without making users hunt across consoles. Follow the current cash-retail path through `Mark deal sold`, packet generation, signed-evidence review, finalization and actual vehicle delivery. The inventory `/vehicles/[id]/sale` route checks the As-Is mode and is not a generic cash-sale delivery endpoint. If an existing post-finalization delivery route cannot be established, flag it as a pilot blocker for separate review.
4. Check direct URLs, query parameters, browser Back and return links from Inventory, Customer 360, Deals and Paperwork. Reuse supported return conventions. Accept only validated internal destinations and recheck the actor's permission at the destination.

## Code and workflow evidence

- Navigation and shell: [server workspace definitions and route checks](../../src/server/auth/navigation.ts), [signed-in layout](../../src/app/(app)/layout.tsx), [console navigation](../../src/components/layout/console-navigation.ts) and [CRM route authority](../../src/features/crm/crm-route-authority.ts).
- Domain boundaries: [deal continuity service](../../src/server/deal-continuity/service.ts), [CRM Next access](../../src/server/crm-next/access.ts), [Sales Documents service](../../src/server/sales-documents/service.ts) and [Prisma schema](../../prisma/schema.prisma).
- Operational baseline: [current-state audit](https://chatgpt.com/library?file_id=libfile_fde3_f-927bbd8374008191938d64d48c343729_c348bfe89d04819188b2b0854f26db9e&account_id=personal), [inventory-to-frontline pilot runbook](../INVENTORY_TO_FRONTLINE_PILOT_RUNBOOK.md) and [cash-retail packet workflow](../CASH_RETAIL_SALE_PACKET.md).

This is a source-backed navigation proposal and records the owners' reported workflow success. It does not independently establish the routes and steps exercised, production role grants, effective flags or the recorded delivery transition.
