# Accounting Review Assistant pilot

The assistant compares an unmatched statement row with eligible Wave entries in the selected statement period. It can pass through a complete processor payout suggested by the existing reconciliation logic. For allocation, it compares only prior approved, exported, or confirmed single-account examples or an existing recurring rule. Potential transfers, processor payouts, and auction lines without enough purchase context are sent to staff review. Receipt comparison remains local and never sends a receipt image or text to the provider. The Close Assistant reads the existing monthly checklist and points to available next actions.

## Connect the optional provider

The default is local evidence rules. An operator can set these server-only values and restart the service when ready to run a provider pilot.

- `ACCOUNTING_AI_ENABLED=true` permits optional model ranking.
- `ACCOUNTING_AI_API_KEY` must be injected using the installation's secret store. Do not add it to a client environment or commit it.
- `ACCOUNTING_AI_MODEL` names a provider model available to the project that supports structured outputs on the OpenAI Responses API.

The provider receives a task name, numbered options, and evidence features such as date distance, number of shared words, and approved-example counts. It receives no row IDs, transaction amounts, descriptions, account names, original documents, account or customer identifiers, or bank credentials. No tools are connected. Requests set `store: false`, which is not a guarantee of zero retention. Review the provider's actual data-handling terms for the deployment. If configuration is missing, a response fails validation, or the provider is busy or unavailable, the original local order remains usable. A reviewed set of candidates is reused for the same actor, row, source selection, and accounting revision. To stop all model calls, unset the enable flag and restart.

## Pilot acceptance

Start with December 2025 using an isolated copy or approved pilot evidence. Compare elapsed time for reviewing unmatched items and allocations, count suggestion corrections, and compare ending statements and Wave after the ordinary review. Include multiple same-amount candidates, internal transfers, gross/fee/net payouts, and an auction charge without a verified vehicle. Verify recommendations do not post or approve anything. Record the baseline and results before enabling provider ranking in production.

Audit events record suggestions shown, staged candidates, and dismissals. Staging populates the existing match selection or unsaved allocation form. Saving an accounting action remains a separate operation with the normal approval, balance, role, and stale-state checks. No connections for bank access, payment, tax filing, or background execution are granted to the assistant.
