# 03. Retail DMS first implementation and rollout plan

**Time Motor Sales · Draft for review · December 5, 2026**  
**Planning branch:** `codex/retail-dms` · **Evidence baseline:** `9c8c0551`

## Goal and scope

Carry the already-working sales flows into one compact Retail DMS workspace. Eli and Ancilla have already exercised sales from different entry points successfully. Use that as the before-change baseline and validate that Customer, Deal, Inventory and Lead still lead to the supported actions after reorganization. The goal is continuity and easier execution, not proving the existing sale from scratch. Start with one store, a single vehicle acquired into inventory, one buyer and a cash deal without a trade or financing. Preserve the existing recon, QC and frontline handoffs without making advanced Recon a requirement of the base DMS. Do not implement a replacement CRM, ledger, collections engine, paperwork engine or delivery workflow in this slice.

The [boundaries](01-workspace-boundaries.md) and [route map](02-current-to-target-route-map.md) are the inputs. Approve the planning package and the first build scope before changing application code.

## Milestones

| Milestone | Work | Exit evidence |
| --- | --- | --- |
| **R1. Capture the working baseline** | Record the actions Eli and Ancilla already use, trace the four entry points on a fixture, and identify the actual finalization-to-delivery action and evidence. | A before-change route and record trace with permission expectations and known gaps. Propose new business behavior separately only if an actual gap is demonstrated. |
| **R2. Organize the existing tools** | Add the proposed `/retail` landing and four primary links, keeping Lead reachable from the relevant customer or sales surface. Reuse existing actions and server authorization. Keep old routes and defaults unchanged. | A review URL with compact tools, clear blockers and next actions. The base sale stays usable with optional modules disabled. No migrations, new write paths or outbound side effects. |
| **R3. Verify with staff roles** | Use a separate test database and synthetic fixtures. Eli and Ancilla test first using appropriate existing capabilities on fixture accounts. Cover authorized cross-trained staff, manager-only exceptions, a mechanic-only or otherwise unauthorized role, and a non-pilot control. Test desktop and mobile. | The workflow and failure tests below pass, or the blocker, evidence and owner are recorded. Legacy links and default landings behave the same with the Retail gate off. |
| **R4. Opt-in production pilot** | After explicit release approval, deploy with a server-side rollout switch off by default. Follow the [pilot gates](11-acceptance-and-pilot.md) for separate observation and transaction approvals at one store for Eli and Ancilla. Keep the existing workflow available. | Record deployed revision, rollout owner, pilot users/store, before/after health and first-use feedback. Expand only after signed-off pilot results. |

The R milestones above cover the initial workspace and rollout. The [product and delivery blueprint](05-product-and-delivery-blueprint.md#enhancement-milestones) covers the next enhancement. Complete E0 mapping and review E1, the isolated cash-sale continuity proof, before approving E2 screens or activating a live pilot.

## Cash-retail pilot acceptance

| Case | Expected result |
| --- | --- |
| Acquire and receive | Staff identify the vehicle, confirm acquisition/custody through the existing path and keep distinct canonical vehicle and inventory-unit IDs. A duplicate VIN leads to existing selection or review, not another canonical vehicle. |
| Recon and frontline | Shop and parts work stays on the original record. Before frontline, show the expected recon, QC, title and photo evidence. An unresolved blocker does not advance by closing a Dispatch task. The proper reviewer can resolve it through the existing workflow. |
| Customer, Deal, Inventory and Lead | Confirm new-deal and resume behavior via each supported entry point. Eli and Ancilla take different linked paths into the same test deal and reopen it without duplicate customer, vehicle, deal or jacket records. Unlinked context prompts for selection and out-of-scope URLs remain denied. |
| Compact execution | Each routine form shows the context already carried forward, the current next action and any blocker or missing field. Testers can proceed without memorizing which console owns the action. Deliberate staff edits survive navigation and reopening. |
| Paperwork and delivery | Mark sold as allowed, generate and review the test packet, file synthetic signed evidence, then verify the existing finalization/delivery sequence. Test signing on one day and handing over the keys on another. Paperwork completion must not imply delivery. Check that the authorized handoff stores the actual time and staff actor without granting exception authority. Missing evidence or a restricted exception remains blocked. A generated packet is not evidence of actual delivery, funds settlement or official filing. |
| Retry and return | Reopen after one interrupted save or handoff. The system shows the result or a recoverable error and uses the existing retry mechanism without duplicate deal, record or packet creation. Return links and legacy bookmarks keep context or follow the existing permitted fallback. |
| Gate and regression | Test gate off, permitted pilot user, non-pilot user and user without the underlying domain permission. No landing-page change, widened permissions or unrelated workflow regressions. |

Start with existing browser coverage for [workspace navigation](../../src/tests/e2e/workspace-navigation.spec.ts), [inventory intake](../../src/tests/e2e/compact-inventory-intake-staging.spec.ts), [repair readiness](../../src/tests/e2e/repair-workflow-readiness.spec.ts), [parts recovery](../../src/tests/e2e/parts-rollout-recovery.spec.ts) and [cash-retail paperwork](../../src/tests/e2e/cash-retail-sale-packet.spec.ts). These are candidate checks, not results for this plan. Add focused coverage where the Retail entry, role gate or cross-workspace return is new.

## Product packaging boundary

Verify an ordinary cash sale still works with optional modules hidden or disabled in the test setup. Basic paperwork and document capture stay in the base. Packaging, pricing, billing and onboarding are later decisions, and the initial internal pilot is not a commercial release. Before any external rollout, separately verify isolation between dealership accounts, organization-specific settings and enforceable module permissions.

## Pilot operations and rollback

- **Before enabling:** Keep production data, staff roles, DealerCenter, Wave, payment providers and outbound communications unchanged. Test without live credentials or delivery channels. Confirm the fallback interface can open any record created or updated via the existing write paths.
- **Pause on:** Any permission leak, duplicate record, missing or incorrect record link, or inability to complete a critical handoff. Disable the Retail switch and send pilot staff back to the existing links. Record affected actions and references and verify completion through the legacy path.
- **Rollback limit:** Disabling a workspace does not undo an inventory update, deal status or saved document. Preserve evidence and use the source workflow's approved correction or recovery procedure. Do not reset or restore production data just to undo navigation.
- **Sign-off:** Owner/GM confirms workflow scope and participants. Development review confirms permissions, link compatibility and test evidence. Designate the person who can disable rollout before a live pilot. A deployment health check is required but not sufficient to call the pilot successful.

For each test record the environment/revision, role, route, linked record references, expected and actual result, retry outcome and evidence. Follow the [Enterprise Refinement Standard](../ENTERPRISE_REFINEMENT_STANDARD.md) for release verification. This document authorizes no implementation, production pilot or deployment.
