# TMS Products, Accessories & F&I Management — Enterprise Workflow Standard

**Owner:** Time Motor Sales General Manager · **Established:** January 1, 2027 · **Status:** Implementation baseline; production activation requires review.

## Purpose and authority

The Retail DMS **Products & Accessories** tool is a compact operations workspace, not another dashboard. Products are managed centrally, selected with the customer in the authoritative deal, confirmed by the signed contract, delivered through the appropriate service/parts workflow, and serviced or reconciled after sale. The existing Retail DMS pilot, CRM/deal permissions, inventory cycle, accounting, document library, and shop approval controls remain authoritative.

| Layer | System of record | Staff action |
|---|---|---|
| Catalog | Store-scoped approved product and provider records | Search, compare, manage price/eligibility; manager approval before a product becomes available |
| Deal | Existing DealDeskDraft and pathway-specific terms/calculation | Quote and document voluntary selection; compare without/with products; no parallel totals |
| Contract | Existing signed deal jacket and approved provider originals | Retain the actual election, contract/version, provider reference and evidence; never issue a substitute contract |
| Fulfillment | Existing parts, RO, We Owe and delivery authorities | Track product-related follow-up and link to authorized work; no implied order or repair authorization |
| After-sales | Existing contract administrator, warranty/claim and accounting records | Record requests, dates, evidence, handoffs and confirmed disposition; no automatic refund, charge, or ledger posting |

## Benchmark basis and design choices

Public DealerCenter training shows products added during financing (https://support.dealercenter.net/hc/en-us/articles/10351403066644-Working-Deals-and-eContracting-with-Preferred-Lenders). Dealertrack/Darwin documents in-deal menu, payment and contract continuity (https://us.dealertrack.com/content/dealertrack/en/f-and-i/emenu.html); its provider remittance is conditional (https://us.dealertrack.com/content/dealertrack/en/fi-aftermarket-remit-contract.html). Reynolds docuPAD documents electronic presentation, contracting and audit retention (https://www.reyrey.com/solutions/econtracting/docupad-system). Insignia documents accessory pricing, fitment and fulfillment (https://www.insigniagroup.com/ig-suite). Public descriptions establish feature existence, not private workflow permissions or verified persistence. TMS uses its own design, not copied vendor UI, assets, or contract text.

## Compact tool

Default to Catalog, with search, categories, status and concise rows; tabs: Catalog, Deal products, Contracts, Installations, Cancellations, Providers. A catalog exists even with zero deals. Keep details expandable; no charts or duplicated dashboards. Deal worklist keeps existing Mine/Store authorization, exact deal and return context, and only offers supported paths. Start with a broad unconfigured product reference list; neither a proposed catalog entry nor a price constitutes an offer. Keep external provider submission and live finance operations off until approved and integration tested.

## Product/provider master

Store-scoped immutable product IDs, stable code, name, type/category, provider, pricing method, approved price/cost if known, eligible pathways, vehicle fitment/limits, tax-review evidence, installation requirement, terms/cancellation notes, active/inactive status, revision and audit. Optional providers are not inferred from brand names; record real approved supplier/administrator and supporting terms. No credentials, bank details or external transmissions in this tool. Manager authority is required for master records, and only approved product/price/eligibility may be offered. Inactive and reference-only products remain discoverable for planning but cannot be sold by this catalog. Historical contract/election data must not change when master prices change.

## Deal and lifecycle

Preserve the existing BHPH and outside-financing terms editors and their authoritative calculations; provide a catalog reference link in each editor without modifying the open deal; do not represent unsupported cash, lease or direct lender paths as supported until pathway-specific eligibility, tax and payment integration is verified. Present independently selected options with no default acceptance. Record price, description, explicit acceptance/decline and relevant disclosure evidence before contracting; material changes require new review. Do not confuse the statutory dealer warranty or lender-required security with voluntary customer products. A contract reference/status in this workspace is an administrative follow-up, not proof of coverage, signing, authorization or remittance. Installation follow-up requires actual linked RO/parts/We Owe evidence before completion; provider fulfillment, warranty claims, cancellation and refunds need authoritative evidence and relevant role review. Repeated submissions must not create duplicates; stale revisions fail closed. Record who, when, source IDs and reasons; never overwrite signed originals or silently alter a ledger. No automatic external message, signature, provider remittance, inventory release, repair order or refund issuance.

## Compliance baseline

- MN Revenue motor vehicle sales guidance: https://www.revenue.state.mn.us/book/export/html/19231 and warranties/maintenance https://www.revenue.state.mn.us/guide/warranties-recalls-and-service-contracts-0. Classify taxes per product, use exact applicable basis, never infer all products share one rate; preserve existing server calculation authority.
- MN used-vehicle warranty: https://www.revisor.mn.gov/statutes/cite/325F.662. Statutory coverage and exceptions are separate from optional products.
- MN GAP: https://www.revisor.mn.gov/statutes/cite/59D/full. Check valuation, product eligibility, exact mandated disclosures, free-look/cancellation/refund terms and applicable deadlines before activating a real GAP product.
- CFPB optional products: https://www.consumerfinance.gov/ask-cfpb/am-i-required-to-purchase-an-extended-warranty-or-guaranteed-asset-protection-gap-insurance-from-a-lender-or-dealer-to-get-an-auto-loan-en-807/. No forced optional add-ons or hidden fees. Supplier originals, official forms and approved product-specific legal terms remain authoritative.

## Delivery slices and acceptance

1. Catalog and providers: available independent of deal count; search/filter; manager creates/updates with durable state; staff cannot alter pricing; cross-store access denied; missing migration fails visibly, never falls back to pretending configured products exist.
2. Deal worklist: show eligible existing editable deals in valid paths, open exact terms; unsupported paths clearly distinguished; saved/reopened authoritative calculations unchanged by browsing catalog.
3. Contract, fulfillment and after-sales: evidence-oriented administrative work items tied to an authorized actual deal, explicit role and case type, no invented provider submission or financial state. A resolution is a staff-recorded disposition, not system verification of a signed document, completed installation, claim, refund or ledger transaction. Only the authorized deal owner may view or maintain their administrative product follow-up; manager ownership of product/provider masters does not bypass other deal owners' scope. No expansion of shared-cash worksheet access into product follow-up notes. Verify reload, stale write, duplicate retry, wrong-store and wrong-deal rejection, prior history retained.
4. Deeper integration: exact catalog selection to all supported pathway calculators, customer election and signed document revisions, actual provider quote/booking, authorized RO/parts/We Owe and accounting reconciliation. Only enable each after isolated role-based end-to-end checks, real approved vendor contracts and owner approval. No fake success or substitute documents.
5. Reporting: derive from real confirmed transaction and reconciliation records; keep separate from daily tool. No sample revenue treated as actual.

## Release

Review branch codex/general-operational-refinement, baseline 744bd069. Isolated tests, no changes to production or external services. Apply additive migration only to explicitly verified isolated review database; never silently run against production. Document what remains manual or unsupported. Owner reviews actual application before local commit; merge, migration in production, push and deployment require separate authorization.
