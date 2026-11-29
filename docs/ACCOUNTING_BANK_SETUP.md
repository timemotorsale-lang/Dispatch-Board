# Wells Fargo and Capital One accounting setup

## First comparison

Start December 1, 2025. Compare December 2025 first, then work forward one month at a time. Verify the December opening balance for each applicable account using its actual prior statement or other approved opening-balance evidence. Keep Wave as the official ledger. Compare each bank or card account independently, including accounts that had no activity. Use a masked internal account label and keep original statements in the existing protected document location. Do not paste passwords, tokens, or full account numbers into the console.

1. In Accounting Console, use **Banking → Bank & card accounts** to see monthly evidence and the next action per account. Open **Banking → Import statements** and add or select the working bank or card account. Save its financial institution as **Wells Fargo**, **Capital One**, **U.S. Bank**, or **Chase**. Set up each account separately even when the institution is the same.
2. Download account-level activity and obtain the matching original statement. If a card closes on another day, reconcile its actual statement cycle first. For a calendar month comparison, assemble or obtain verified coverage and balances at the calendar cutoffs. Do not reuse the issuer's different cutoff as if it were month-end.
3. Preview the report with the opening and ending balances. For a CSV without column names, choose **First row is a transaction** and map the numbered columns. Confirm signed direction and coverage in the preview rather than relying on a presumed layout.
   In **Banking → Import statements → December 2025 opening evidence**, a reviewer records the date, the separately verified statement and Wave balances, and the evidence reference when the November signed-off pair is not already available. The backfill checks these against December's opening, without creating a journal.
   For zero activity, retain the original statement and import a header-only file containing `Date,Description,Amount` with header mode on and verified opening and ending balances that are equal.
4. Import the Wave account detail for the same verified period. When a payment moves between two company accounts, use **Banking → Transfers** to link the equal and opposite statement rows after checking both records. It does not replace reconciliation to Wave, and it prevents creating a second income or expense allocation for either side. If the transactions are more than seven days apart or imported processor evidence could explain one side, an accounting reviewer records the exception. An already reconciled processor payout cannot also be classified as a transfer. Resolve differences, classify items still awaiting review, and retain evidence of the tie-out for the shadow ledger comparison.

- [Wells Fargo account activity downloads](https://www.wellsfargo.com/help/online-banking/activity-faqs/)
- [Capital One Business activity download guidance](https://www.capitalone.com/learn-grow/business-resources/capital-one-business-and-quickbooks-integration/)

## Live connection candidate

Evaluate a read-only provider-hosted OAuth connection for each account in parallel with the statement workflow. Plaid is a candidate because its documentation covers an institution-hosted consent flow and both named institutions. Verify support for the exact Time Motor Sales accounts and permitted transaction history on the approved production provider before enabling a connection. A successful authorization is not proof that all transactions were imported.

- Use a server-side provider configuration with environment-specific credentials, an approved callback, session replay prevention, and organization-scoped encrypted access tokens. Do not send the token to the browser.
- Store each approved external account mapping separately. Preserve posted transaction IDs and sync cursor. Treat a missing feed, partial response, revoked consent, or unavailable range as incomplete.
- Compare each connection to an original monthly statement before showing verified coverage. Keep the existing file fallback and retain previous trusted evidence if a connection pauses.
- Do not request payments or payment initiation as part of the reconciliation connector. No provider credentials or production consent are configured in the present build.

[Plaid institution-hosted OAuth setup](https://plaid.com/docs/link/oauth/). [Capital One's data-sharing announcement](https://www.capitalone.com/about/newsroom/data-sharing-agreement/).
