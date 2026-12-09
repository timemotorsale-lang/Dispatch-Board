# 11. Acceptance testing and production pilot

Separate workspace access from transaction authority. The existing pilot switch controls entry only. A writable downstream page can change shared production records.

## Evidence and release decisions

1. **Isolated sandbox.** Use synthetic data and isolated services. Prove the [cash walkthrough](05-product-and-delivery-blueprint.md#e1-walkthrough-and-acceptance), competing drafts, stale edits, conflicting sales, wrong-store access, interrupted writes, switch on and off, and legacy recovery. Verify the actual owner browser can reach the preview. A server response alone cannot establish usability.
2. **Deployment with access off.** Only after explicit release approval, follow the [enterprise release standard](../ENTERPRISE_REFINEMENT_STANDARD.md). Record reviewed revision, health, legacy smoke results, rollback owner and disabled route checks. No activation is implied.
3. **Production observation.** Require separate approval for Eli and Ancilla at one store. First prove a server-enforced read-only boundary in isolation, including direct mutation attempts, altered IDs, stale sessions, exports and links to writable tools. Keep editors outside the observation flow. Do not rely on hidden buttons or a client-supplied mode. Preserve ordinary legacy permissions outside the pilot. If isolation cannot be demonstrated, leave access off.
4. **Controlled production transactions.** After observation review and separate authorization, record eligible transactions, permitted actions, participants, monitoring window and named stop owner. Confirm independent approval is feasible. Reconcile each approved deal against its sources. Never create synthetic sales in production.
5. **Adopt, revise or retire.** Eli and Ancilla review discrepancies, completion time and usability. Record the decision. Expansion requires explicit approval. Retirement removes pilot access and preserves transactions.

## Evidence record

Capture revision including local changes, environment, role, store, route, redacted references, preconditions, expected and observed results, persisted before and after counts, retry outcome and evidence location. Mark Passed, Failed or Not run. Separate source inspection, mocked tests, persisted tests and human walkthroughs. Never commit customer data or credentials.

Require all critical scenarios to pass, no unauthorized action, duplicate transaction or silent critical failure, and traceable consequential changes. A blocked test remains unverified. Report usability results against [09](09-user-experience.md) separately.

Stop on permission leakage, wrong linkage, duplicate writes, unexplained money or custody differences, or failed critical handoff. Disable the pilot, verify direct and navigation denial including existing sessions, resume through legacy tools and reconcile affected records. Preserve evidence. Disabling access does not undo writes. Use authorized source corrections and obtain fresh approval before resuming.
