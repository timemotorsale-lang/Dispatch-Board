# Retail DMS preview and pilot

Retail DMS adds a navigation layer at `/retail`. It does not write inventory, deals, or paperwork. The existing destinations continue to enforce their own permissions, read scopes, actions, and rollout flags. The gated global Retail DMS link provides the way back without replacing the destination URL or adding a return redirect parameter.

## Open the isolated preview from Windows

From Windows PowerShell 5.1 or PowerShell 7 run the following command. The preview requires the project dependencies and local PostgreSQL 18 binaries.

```powershell
node "C:\workspace\dispatch-retail-dms\scripts\start-retail-dms-preview.mjs" --open
```

The `--open` option opens Needs Attention using the address of the newly verified preview. Use `--build` when the preview build is missing or needs refreshing. Use `--verify-only` for a disposable two-account save, reload and stale-revision check that stops the server afterward. Keep the terminal open and use the URL printed after the signed-in page check. The launcher prefers web port 3334 and allocates an available loopback port for the synthetic database. Each launch seeds a fresh buyer, unit, cash draft and linked workflow context. The preview manager is `morgan.manager@local.test` and the coordinator is `avery.ops@local.test`. Both synthetic accounts use `dispatch123!`. See the [local walkthrough](14-local-build-review.md).

The server-side `RETAIL_DMS_SHARED_CASH_TERMS` switch enables the approved two-account cash worksheet in the isolated preview. Both accounts must have active access at the same store. Editing keeps the deal owner and records the actual editor. Signed or reviewed evidence and advanced sale states direct staff to the source correction process.

A working navigation preview does not establish cash-sale continuity or authorize a live pilot. Use the [E1 walkthrough and acceptance checks](05-product-and-delivery-blueprint.md#e1-walkthrough-and-acceptance) to prove the deal, active jacket, and physical handoff on the same transaction before activation.

## If several consoles fail to open

An older preview can exhaust its local PostgreSQL connections and show “Couldn't open this console” across otherwise working pages. Launch the updated script in PowerShell and open the URL it prints. It starts a fresh synthetic database with a bounded connection pool, so the new session starts with the original demo fixture. The current launcher prefers port 3334 so it is easier to distinguish from the older preview on 3332. If 3334 is occupied, use the printed URL and sign in again.

Every launch checks Ownership & Support, Customer Timeline, Forms Library, Needs Attention and Search before printing the review address. Verification mode also exercises the core Retail destinations concurrently and tests a shared deal edit.

## Governed pilot switch

The existing switch cannot enforce observation-only access. Before production activation, prove the [Version 2.0 pilot controls](11-acceptance-and-pilot.md) in isolation. A link into a writable editor leaves the observation boundary. Keep the switch off if that boundary cannot be enforced.

- `RETAIL_DMS_PILOT=on` enables evaluation of the pilot allowlist. Unset or set it to `off` to turn off all entry points and block the route.
- Set `RETAIL_DMS_ORGANIZATION_ID` to the active deal organization and `RETAIL_DMS_LOCATION_ID` to the approved store. Use up to three exact existing account IDs in `RETAIL_DMS_USER_IDS`, comma-separated. Verify every user has active membership at that store and an eligible CRM or Inventory workspace already.
- For the three-person entry, set `RETAIL_DMS_SHARED_CASH_USER_IDS` to the two approved cash worksheet editors, separate from the three entry accounts. A two-person entry can continue using its original configuration. Inventory access does not turn on shared cash editing or change release authority.
- These server-only settings gate the workspace, not the records. They do not turn on CRM Next, grant paperwork access, or expand inventory, customer, deal, or location permissions. Do not enable a wider module or grant a new role just to make a launcher available.
- Deploy first with the switch off, verify the existing application, and activate the exact approved accounts only after pilot authorization. Reload or restart using the deployment's configuration mechanism as needed. After disabling, verify direct access and both entry points are gated. Existing transactions remain in their source records.

For the usual GitHub rollout, set the `RETAIL_DMS_PILOT_CONFIG` Actions secret in the `production` environment, then run **Deploy Production** from `main`. Use compact, single-line JSON with verified IDs for the approved store and accounts. Do not store production staff IDs in a repository variable or commit. Example shape:

```json
{"mode":"on","organizationId":"org-id","locationId":"store-id","userIds":["eli-id","ancilla-id","brock-id"],"cashEditorIds":["eli-id","ancilla-id"]}
```

Use `{"mode":"off"}` and run the same workflow to turn access off. Deleting the secret instead defers to the existing server configuration. The workflow verifies the app container received the requested settings. Test the signed-in entry separately for all three accounts. Brock's inventory approvals still require his existing release authority, including a different requester and approver.

## Source trace

| Entry | Verified in source | Limit |
| --- | --- | --- |
| Customer | Customer 360 opens the saved deal by draft ID from the customer record. | The existing customer read and deal access rules apply. |
| Deal | The saved deal desk uses the draft ID. Paperwork can reopen by draft ID or jacket ID. | A draft, its opportunity, and its jacket have distinct identities. |
| Inventory | The existing vehicle tool sends a canonical vehicle ID into the retail deal start route. | This is a start path, not proof of automatic draft resumption. Use the existing saved deal path to resume. |
| Lead | Pipeline conversion can link an accessible existing draft and requires a linked customer for conversion. | An unlinked lead does not establish a canonical vehicle, and existing ownership and conversion checks still apply. |
| Sale and delivery | The cash-retail workflow marks the draft sold and proceeds through packet and paperwork review. Inventory Retail Completion has a separate custody action requiring the existing release capability and recording the actor and time. | Same-transaction linkage from the cash draft and jacket to physical handoff has not been established by this source trace. Do not treat marking sold or finishing paperwork as delivery. Require runtime proof before a staff pilot. |

Use only isolated data for browser tests. The Retail DMS browser suite is opt-in with `RETAIL_DMS_E2E_MODE=on` or `off` and expects a correspondingly configured local preview with the synthetic development manager and coordinator accounts. The existing cash packet browser suite mocks certain writes and is not proof of production record continuity.
