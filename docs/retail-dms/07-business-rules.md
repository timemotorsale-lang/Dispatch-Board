# 07. Business rules and approval matrix

Use this matrix during E0 and E1. Pilot membership grants no business capability. Record actual allow or deny results for Eli and Ancilla's representative synthetic accounts, an unauthorized actor and an out-of-store actor. Do not infer authority from job titles.

| Action | Decision owner and rule to verify | Negative test |
| --- | --- | --- |
| Start or resume | CRM and Deal Desk enforce organization, store and record access | Substitute an inaccessible deal ID |
| Review or correct packet | Sales Documents applies current review and version rules | Attempt to overwrite signed history |
| Verify funds or reverse payment | Identify authoritative source and permitted verifier during E0 | Enter a declaration only or reuse another sale's receipt |
| Request and authorize sale | Inventory checks INVENTORY_RELEASE_MANAGE, amount limits and independent exact-version approval | Requester attempts approval, then price changes |
| Record readiness | Inventory checks INVENTORY_READINESS_VERIFY and records holds | Attempt to skip an unresolved hold |
| Complete delivery | Inventory checks INVENTORY_RELEASE_MANAGE and SOLD_AWAITING_DELIVERY | Test unauthorized actor, wrong unit and repeated request |
| Unwind | Existing request and independent decision process | Requester attempts to approve own unwind |

Inspect [Inventory retail completion](../../src/server/inventory-retail-completion/service.ts) and the underlying policies. Test permissions through the server as well as visible controls. Verify denied requests preserve state and reveal no restricted details.

For each decision record the source ID, requester, approver, terms version, amount where applicable, reason, outcome and time. A changed material term requires the source to reassess validity. If that behavior is missing, report it.

For the two-person pilot, prove a feasible requester and independent approver pairing with actual grants. If neither pairing works, keep the transaction pilot closed. Do not grant access or remove independence to make a test pass.

Price floors, discount limits, appraisal limits, document exceptions and promised repair approvals are policy candidates. Inventory existing rules first. Eli must select any new thresholds and delegation limits before enforcement. Use a single manager queue pointing to source decisions.
