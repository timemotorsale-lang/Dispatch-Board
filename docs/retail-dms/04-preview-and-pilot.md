# Retail DMS preview and pilot

Retail DMS adds a navigation layer at `/retail`. It does not write inventory, deals, or paperwork. The existing destinations continue to enforce their own permissions, read scopes, actions, and rollout flags. The gated global Retail DMS link provides the way back without replacing the destination URL or adding a return redirect parameter.

## Open the isolated preview from Windows

If a preview started by automation is not reachable from Edge, start it from a regular Windows PowerShell session using `scripts/start-retail-dms-preview.ps1`. The launcher uses the existing compiled `.next-e2e-retail-build`, creates a fresh loopback-only PostgreSQL cluster, seeds synthetic accounts and a cash draft, and verifies a signed-in request before printing the link. Keep that PowerShell window open while using `http://127.0.0.1:3332/retail`. No production configuration or data is used. Use `-VerifyOnly` for a startup check that stops the preview afterward.

A working navigation preview does not establish cash-sale continuity or authorize a live pilot. Use the [E1 walkthrough and acceptance checks](05-product-and-delivery-blueprint.md#e1-walkthrough-and-acceptance) to prove the deal, active jacket, and physical handoff on the same transaction before activation.

## Governed pilot switch

The existing switch cannot enforce observation-only access. Before production activation, prove the [Version 2.0 pilot controls](11-acceptance-and-pilot.md) in isolation. A link into a writable editor leaves the observation boundary. Keep the switch off if that boundary cannot be enforced.

- `RETAIL_DMS_PILOT=on` enables evaluation of the pilot allowlist. Unset or set it to `off` to turn off all entry points and block the route.
- Set `RETAIL_DMS_ORGANIZATION_ID` to the active deal organization and `RETAIL_DMS_LOCATION_ID` to the approved store. Use up to two exact existing account IDs in `RETAIL_DMS_USER_IDS`, comma-separated. Verify both users have active membership at that store and an eligible retail workspace already.
- These server-only settings gate the workspace, not the records. They do not turn on CRM Next, grant paperwork access, or expand inventory, customer, deal, or location permissions. Do not enable a wider module or grant a new role just to make a launcher available.
- Deploy first with the switch off, verify the existing application, and activate the exact approved accounts only after pilot authorization. Reload or restart using the deployment's configuration mechanism as needed. After disabling, verify direct access and both entry points are gated. Existing transactions remain in their source records.

## Source trace

| Entry | Verified in source | Limit |
| --- | --- | --- |
| Customer | Customer 360 opens the saved deal by draft ID from the customer record. | The existing customer read and deal access rules apply. |
| Deal | The saved deal desk uses the draft ID. Paperwork can reopen by draft ID or jacket ID. | A draft, its opportunity, and its jacket have distinct identities. |
| Inventory | The existing vehicle tool sends a canonical vehicle ID into the retail deal start route. | This is a start path, not proof of automatic draft resumption. Use the existing saved deal path to resume. |
| Lead | Pipeline conversion can link an accessible existing draft and requires a linked customer for conversion. | An unlinked lead does not establish a canonical vehicle, and existing ownership and conversion checks still apply. |
| Sale and delivery | The cash-retail workflow marks the draft sold and proceeds through packet and paperwork review. Inventory Retail Completion has a separate custody action requiring the existing release capability and recording the actor and time. | Same-transaction linkage from the cash draft and jacket to physical handoff has not been established by this source trace. Do not treat marking sold or finishing paperwork as delivery. Require runtime proof before a staff pilot. |

Use only isolated data for browser tests. The Retail DMS browser suite is opt-in with `RETAIL_DMS_E2E_MODE=on` or `off` and expects a correspondingly configured local preview with the synthetic development manager and coordinator accounts. The existing cash packet browser suite mocks certain writes and is not proof of production record continuity.
