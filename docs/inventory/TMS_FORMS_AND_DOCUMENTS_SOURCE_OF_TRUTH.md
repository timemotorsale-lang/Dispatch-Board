# TMS Forms & Documents — Implementation Source of Truth

**Product:** Time Motor Sales Dispatch Board  
**Version:** 1.0.0  
**Date:** 2027-01-01  
**Owner:** Time Motor Sales / General Manager  
**Status:** Proposed governing specification for owner adoption; no implementation or release implied  
**Target branch:** `codex/general-operational-refinement`  
**Intended repository path:** `docs/inventory/TMS_FORMS_AND_DOCUMENTS_SOURCE_OF_TRUTH.md`

## 1. Non-negotiable product rule

TMS Forms & Documents is a **compact execution tool, never a dashboard**. Staff come here to find, prepare, preview, print, download or retrieve a document for a specific business task. Do not add KPI cards, charts, activity feeds, scorecards, progress dashboards, redundant headings, welcome banners, decorative numbering, or explanatory filler. Do not turn form selection into a compulsory multi-step wizard. Administrative reporting, exception triage and lifecycle control remain in their existing workspaces.

The catalog may be extensive; the staff-facing surface must remain brief. Optimize the frequent task, not the number of features visible at once.

## 2. Outcome and scope

From a selected vehicle, authorized staff can open Forms & Documents in one action, search or select one or more forms or a reusable pack, confirm the vehicle and applicable context, fill only missing necessary values, preview exactly what will be generated, then print or download. They can return to the same vehicle without losing their working context. Issued and uploaded copies are retrievable through the existing Document Library and owning workflow.

The catalog is a shared native mini-application. It does not introduce a second vehicle record, customer record, deal jacket, document archive, workflow engine, valuation engine or financial system. Printing an operational form does not advance inventory lifecycle, approve recon, establish a vehicle hold, collect a deposit, complete a sale, release a unit, submit title paperwork or confirm a signature. Those actions remain governed by their existing domain workflows.

## 3. Name and locations

- **Forms & Documents** is the visible staff-facing action and window title.
- **TMS Forms Catalog** is the central template administration name.
- **Forms**, **Print Packs**, **Saved documents** are the three contextual views. Default to Forms, not a dashboard or a menu of modules.
- On Vehicle Details, show a recognizable Forms & Documents action near Capture/Acquisition & Intake, not buried solely in the overflow menu; overflow may repeat it on constrained widths.
- In the selected Inventory unit worklist, add Forms & Documents to the existing horizontal vehicle links (alongside Vehicle journey).
- Expose the same context-aware tool from Acquisition & Intake, Recon/Repair Workbench, Customer 360, Retail DMS and Inventory Console as appropriate; retain existing primary actions.
- A central catalog entry may browse blank or context-independent forms; vehicle-specific output must select/confirm a vehicle first. Settings contains template and shared pack administration for authorized roles.
- Preserve return origin, vehicle ID, deal/repair context where applicable, and existing navigation. Never infer a customer from a name or assume an active deal solely because a VIN matches.

## 4. Compact interaction contract

Desktop: a wide, focused dialog or dedicated tool surface using TMS design tokens. Use a narrow sticky vehicle context header (year/make/model, color where recorded, stock; VIN when needed), a single search/filter toolbar, a scrollable dense list and a sticky action row. On smaller widths, use a full-screen sheet or responsive page with accessible labels; preserve selection, keyboard focus, error feedback and return navigation. Do not copy proprietary UI artwork, trade dress or document text.

Default list: frequently used and lifecycle-relevant forms first, then searchable catalog; search by name, alias, form ID and category. Categories and language are compact filters. Show form name, category and language in the default list; form ID, revision, type, provider, jurisdiction, signature support and actual availability in details or optional columns. Select with checkboxes; allow one or many forms, with visible count and clear selection. Selecting a pack expands its members for review, and staff can adjust that selection without changing the saved pack. No forced filtering or category navigation.

Footer: **Preview | Download PDF | Print**, with **Save as Print Pack** when authorized. Preview shows the exact selected form sequence, vehicle context and required inputs. The PDF/print output must match preview and must not include application chrome or unintended internal information. In the Saved documents view, provide open/download and existing authorized capture/upload/review actions; do not duplicate storage. A failed operation must preserve selections and entered values, explain the actionable cause and permit a safe retry.

Keep status text short and only where it affects an action. Do not hide legal disclosures, validation, missing required values, permission restrictions or preview warnings for density. A new section must justify itself by enabling an actual task.

## 5. Source-of-truth boundaries

Reuse:
- Existing Document Library for document identity, classification, storage, associations, permission policy, review, audit and retention (see docs/document-library/SOURCE_OF_TRUTH.md).
- Existing Sales Documents for deal jackets, transaction packets, review and finalized copies; preserve pathway-specific and signing controls.
- Existing cash print-pack patterns (`src/lib/cash-sale-print-library.ts`, `src/server/sales-documents/cash-print-packs.ts`) and DocumentLibraryPacketTemplate where compatible; do not bypass the existing pack policy.
- Vehicle identity and inventory-unit authoritative data, acquisition/appraisal, inspection, repair orders, pricing, reservation and title workflows as field sources. Respect draft vs confirmed data and source/freshness.
- Existing approved TMS vehicle inspection checklist, recon work order, standard repair work order, rental, lease and sales documents where applicable. Locate and verify exact versions before enabling; do not silently replace these standards.
- Existing inventory workbench architecture: contextual forms that execute business commands continue to be used only through their domain entry points. This catalog adds document preparation/retrieval, not generic command execution, and does not supersede the current-action hierarchy.

Never fabricate VIN, odometer, color, dates, approvals, warranty terms, signatures, customer details, title status, market value or missing legal data. For blank optional facts use clear blanks or not recorded where appropriate; distinguish internal previews with incomplete data from issuance-ready forms. Correct authoritative data through its existing authorized editor, not a hidden catalog mutation.

## 6. Target catalog register (seed scope)

This register is an extensible coverage target, not a declaration that each item is required for every vehicle or already available. Deduplicate equivalent vendor variants into a canonical template with aliases or layout alternatives. Each item must have a jurisdiction/usage rule where relevant, a source and an owner. The following categories follow the inventory journey:

| Category | Target forms and document types |
| --- | --- |
| Sourcing & appraisal | Appraisal summary; trade-in, auction, mechanical and body condition appraisals; recon cost estimate; comparable market report; purchase offer; maximum purchase price; retail/wholesale valuation; purchase approval; history report cover; auction run list; acquisition decision summary |
| Acquisition & purchase | Vehicle purchase agreement; inventory bill of sale; wholesale PO; dealer invoice; private-party purchase agreement; trade-in acquisition; auction receipt; consignment agreement/intake; seller information; payment authorization; payoff authorization; lien payoff; acquisition cost summary; transport request/receipt/condition |
| Intake & custody | Acquisition/intake summary; receiving report; arrival condition/damage report; VIN verification; mileage worksheet; keys/accessories checklist; property receipt; custody acknowledgment; missing-documents checklist; stock identification; key/windshield/lot tags; transfer authorization |
| Title & ownership | Minnesota title/registration application; dealer reassignment; odometer disclosure; POA; lien release; title receipt; missing/duplicate title; tracking sheet; correction documentation; title branding and prior damage disclosures; ownership verification; release authorization; out-of-state checklist |
| Inspection & recon | Approved TMS Vehicle Inspection Checklist; approved TMS Recon Work Order; approved TMS Repair Work Order; diagnosis; mechanical/body estimates; parts request/PO/receipt; outside vendor authorization/custody/completion; technician worksheet; supplemental repairs; detailing; road test; recall review; structural damage inspection; final QC; recon completion |
| Cost & valuation | Investment summary; detailed/one-page cost sheet; acquisition cost; recon cost; cost approval; carrying cost worksheet; retail pricing; price adjustment; market comparables; expected/actual gross profit; write-down request; licensed valuation booksheets |
| Marketing & frontline | Standard/premium/compact window stickers; feature sheet; promotional flyer; price sheet/windshield display; mirror hanger; reserved/sold tags; applicable FTC Buyers Guide variants in English/Spanish; photography checklist; marketing readiness; listing proof; frontline release approval |
| Inventory control | Physical inventory verification; daily lot list; aging report/action plan; location transfer; department handoff; loan/employee use authorization; borrowed vehicle agreement; movement log; key control; discrepancy; hold/release review |
| Reservations & test drives | Reservation agreement; deposit acknowledgment/receipt; cancellation; refund authorization; test drive agreement/departure/return; condition acknowledgment; demonstration authorization; return acknowledgment |
| Sale & delivery | Existing retail sales agreement; bill of sale; We Owe/You Owe; applicable warranty/as-is/condition disclosures; trade acknowledgment; delivery inspection/acceptance/mileage; insurance checklist; temporary registration documents; closing checklist; cash/outside finance/BHPH/lease packs |
| Wholesale & disposition | Wholesale agreement/bill of sale; auction consignment; dealer transfer; wholesale condition disclosure; auction settlement; salvage disposition; write-off authorization; trade-out; release acknowledgment; disposition summary; listing removal checklist |
| Post-sale & archive | Lifecycle report; investment/profit summary; document index; delivery acknowledgment; outstanding We Owe; post-sale repair authorization; title delivery tracking; exception report; return intake; reactivation review; archive checklist |

Official forms and contracts require the applicable jurisdiction and current source/approval. Use official releases of FTC and Minnesota DVS forms, approved TMS agreements and licensed third-party valuation materials. Do not fabricate a Kelley Blue Book, Black Book, J.D. Power or other provider report; keep unavailable until a permitted source is configured. Spanish and additional language versions must be independently approved for their intended use; a machine translation is not an approved legal form. An advertising sticker is not a substitute for a legally applicable Buyers Guide. Regulatory and legal review gates remain independent of software verification.

## 7. Register and runtime states

For each template store a stable ID, display name, aliases, category, supported context, language, version/revision, issuer/source, jurisdiction, applicable conditions, required fields, sensitivity, template owner, render method, signature capability, approval state, and effective/retired dates. Link to the actual approved asset or existing workflow instead of duplicating content. Distinguish template state (planned, draft, approval required, approved/active, retired) from runtime eligibility (ready, missing data/context, unauthorized, unavailable provider, disabled rollout). Only approved current templates may produce operational output under valid authorization and readiness. Draft preview, if allowed, is labeled visibly and cannot be issued as final.

Generated document identity and revision, template/form version, source context, actor/time and an appropriate evidence/audit association are retained when staff explicitly save an issued copy. Preview/reprint must not falsely record signing, delivery, funding or review. Distinguish working output from issued, uploaded, signed, reviewed and finalized evidence. Preserve historical versions and reprint them faithfully; create a new revision for corrected information without overwriting signed/finalized records.

## 8. Print packs and workflow handoffs

Start with reusable packs for Acquisition & Intake, Appraisal, Trade-In, Recon, Outside Vendor, Frontline Release, Active Inventory, Title & Ownership, Reservation, Test Drive, Wholesale, Retail Cash Sale, Outside Finance, BHPH, Lease, Inventory Audit and Vehicle Archive. Map every member to a canonical template ID and resolve the applicable approved version at selection time. Show missing/unavailable members, never silently omit or substitute them. An ad hoc selection is not a shared pack change.

Use existing manager-controlled pack permissions and organization/location scoping; staff may use packs and make task-specific selections within their authority. Shared pack edits must be concurrent-safe and audited; archive rather than destroy historical evidence. A packet’s operational required/optional checklist remains owned by its domain workflow, not a print selection.

## 9. Implementation slices and release boundaries

1. Catalog contract, stable register, contextual entry points, compact selection and availability, reuse audit.
2. Core existing approved acquisition, inspection, recon, inventory control forms; real rendering and PDF proof, with safe synthetic vehicle.
3. TMS branded merchandising outputs (window stickers/tags), using recorded facts only.
4. Reusable built-in/custom packs; combined PDF, preview validation, print/download, safe retry and saved document linking.
5. Official/regulated and licensed provider forms, approved transaction integrations, language and version governance; no legal/valuation claims from placeholders.
6. Existing library archive/retrieval, authorized signatures where a validated integration exists, cross-workspace role and lifecycle completeness verification. No new external service activation without authorization.

Build in verified slices on codex/general-operational-refinement. Preserve existing unrelated changes. Follow docs/ENTERPRISE_REFINEMENT_STANDARD.md and applicable repository guidance. No commit until the owner reviews the actual local application and explicitly approves. Merge, push and deployment are separate decisions. Production data and settings are not part of the local review.

## 10. Acceptance and regression checks

Record Passed/Failed/Not run with revision, exact role, fixture, observed output and reason for any blocked test. Require independent review of implemented changes.

- **Compactness:** opening the tool shows selection controls immediately; no dashboard elements; the dominant action remains document preparation. Desktop and mobile/zoom, keyboard and screen reader flows work; no clipping/overflow obscures controls.
- **Entry/return:** vehicle details and selected worklist link open the same context; selected ID and return route survive preview and return; no accidental vehicle switching.
- **Search/select:** find an alias or form ID, filter by category/language, select multiple; clear and change selections; pack members and selected counts are accurate.
- **Data:** on older vehicle with recorded mileage/color, populate these from authoritative sources; if absent, show actionable required fields or blank optional fields, never infer.
- **Output:** preview and resulting print/PDF share approved version, ordering and values, contain no app chrome, and fit intended page(s). Verify original one-page TMS RO constraints when applicable. Review actual rendered pages.
- **Access:** authorized inventory staff can use permitted forms; another role or cross-organization/location attempt cannot read restricted data, generate or fetch unauthorized documents through a direct API request.
- **Approval and unavailable:** unapproved/retired template, wrong jurisdiction, missing required deal, absent paid provider, disabled rollout or missing mandatory field does not issue misleading output; clear recovery path.
- **Persistence:** explicitly saved issued copy reopens with exact revision and links; retry cannot create unintended duplicate evidence; old copy remains intact after source correction.
- **Shared pack:** concurrent/stale edits conflict safely, unauthorized edit denied, personal selection does not mutate pack, archive removes from new selection but preserves history.
- **Workflow safety:** printing does not change hold, readiness, repair, deposit/payment, sale, signing, release, title or accounting state. Existing domain commands still operate normally.
- **Local review:** verify actual intended checkout, authenticated role, isolated sample data, exact vehicle route and visible outcome; verify health and relevant adjacent workflows. State any missing real template, provider, legal approval or operational proof honestly.

## 11. Change control

Treat the no-dashboard rule, context, authoritative sources, permission boundaries and truthful availability as binding acceptance criteria after owner adoption. Any proposal to weaken them requires explicit owner approval and a documented revision. New forms are additions to the register, not reasons to add permanent dashboard panels. If a complex new task needs a workbench, route to its existing domain workspace. The catalog is not the place to manage unrelated workflows.

## 12. Evidence and design basis

Owner-supplied DealerCenter screenshots establish visible library/print-pack choices, form identifiers, categories, languages, versions, selection and preview/print controls. They do not establish actual permissions or persistence. Public vendor documentation supports the behavioral benchmarks, not permission to reproduce proprietary screens or templates:
- DealerCenter paperwork: https://support.dealercenter.net/hc/en-us/articles/15335820568212-Printing-Paperwork-Contracting-a-Deal
- DealerSocket inventory: https://inventoryplus.dealersocket.com/products/idms/inventory-management/
- Reynolds ERA-IGNITE: https://www.reyrey.com/solutions/retail-management-system/era-ignite
- CDK document management: https://www.cdkglobal.com/document-management
- Dealertrack digital contracting: https://us.dealertrack.com/content/dealertrack/en/contracting-solutions/digital-contracting-with-dealers.html
- FTC Used Car Rule: https://www.ftc.gov/legal-library/browse/rules/used-car-rule
- Minnesota DVS dealer retention guide: https://assets.dps.mn.gov/files/dvs/QRGDocumentRetentionDealers.pdf

Repository inspection at operational HEAD 6084ebc0 identified Document Library, Sales Documents, cash print packs, acquisition/appraisal, inspection and existing Minnesota retail-sale PDFs. This is inspection evidence only, not proof that specific templates are current or approved for use. The catalog is designed to reuse these foundations. Actual feature coverage and additional legal/licensed requirements must be verified in each implementation slice.


## 13. Initial implementation coverage (2027-01-01)

The initial integrated implementation registers 183 entries across all 12 categories and 17 built-in packs. 89 original operational templates support real PDF rendering; 45 entries hand off to their owning workflow; 38 require an approved document; 11 require licensed provider access. The latter states are intentional safeguards, not renderable substitutes. Existing approved inspection, recon, rental, lease and sales forms remain authoritative in their owning workflows. No external signature or valuation service was activated. Original output uses current recorded vehicle identity; an explicit closed inventory cycle permits internal archive/post-sale worksheets and labels current facts, not a reconstructed historical snapshot.

The new archive uses the existing Capture Archive and Document Library audit records; restricted output cannot use generic capture storage. Shared packs reuse the Document Library packet-template store scoped to location and manager permissions. No schema migration or new system of record is introduced. The built-in catalog is code-managed; legal template approval/version administration and licensed provider activation are not implied by an entry's presence.

Release gate: run actual authenticated local review, save and reopen a PDF against the isolated database, exercise a stale shared pack, inspect browser print on desktop/mobile and verify the selected historical cycle. The application may not be deployed solely on the basis of automated tests.


## 14. Owner-approved TMS document design standard (2027-01-01)

The Inventory Bill of Sale review baseline establishes the visual standard: corporate header, US Letter print format, clear transaction or work-specific sections, appropriate entry space, legible type, no dashboard, and an identifiable revision and page footer. Apply the philosophy, not an identical layout, to native operational worksheets, tags, and merchandising documents. Use explicit document-specific field groups; permit multiline observations and continuation pages, and never silently clip or fabricate facts. Tags and windshield displays are purpose-sized variations. A confirmed asking price is entered explicitly; no trade, acquisition cost, or unverified price is inferred. Existing signed, regulated, workflow, or licensed documents are not redesigned.

Coverage: 183 catalog entries, including 78 purpose-built worksheets, 11 presentation/tag outputs and one Inventory Bill of Sale review draft. This design approval is not legal release for signature. The draft is marked on PDF and cannot be archived through the catalog. 45 entries remain in existing workflows, 11 are licensed-provider references, and 37 remain controlled entries (including five direct official source entries for FTC English/Spanish Buyers Guides and Minnesota PS2000A). Access the original regulator PDF without applying TMS branding or changing its text/layout. Select the applicable front and reverse of the Buyers Guide; the application does not determine warranty eligibility. The other controlled entries remain pending an approved source; no invented statutory or commercial equivalents. Source links do not yet imply automated official PDF prefilling or inclusion in a mixed native print pack.

Verification uses synthetic vehicle facts and document-specific inputs. A 90-page native review packet is generated separately; owner review and authenticated isolated local acceptance remain required before deployment.

## Editable PDF output
For native TMS templates, the Forms & Documents tool offers **Fill PDF**. It generates genuine PDF AcroForm text fields for the prepared document's editable values, with the same vehicle identity, brand, print layout, permission checks, and review warnings. Worksheet initials/date inputs are recordkeeping fields, not electronic signatures or approvals. Staff may open the PDF viewer, type, and save or print using its own controls. Viewer edits do not update inventory or synchronize into the TMS archive. For an archived static copy, enter values in the catalog, then use Preview and Save copy. Official originals, third-party licensed forms, and existing workflow-owned documents retain their owning sources and existing safeguards; no replacement or approval is implied.


## Official and industry source expansion (2027-01-01)

The source register extends the compact catalog in this order: Minnesota title, ownership, dealer licensing and tax originals; federal disclosure, tax, financing and import sources; then industry references. The Source filter and original-source action are available without selecting a vehicle. The registry records issuer, form identifier, known revision (otherwise unverified), source URL, source kind and handling instructions. Links are reviewed against publicly indexed issuer publications; not all endpoints were independently downloaded and tested on the review host. Recheck the issuer before regulated use.

A direct official PDF opens unchanged at its issuer. Guidance and portals are distinct from PDFs; secure reassignment and secure power-of-attorney stock must be obtained through authorized channels. Industry and valuation-provider entries are references, not licenses or downloadable substitutes. No customer or vehicle information is passed to any external source. Official forms retain their original format and any issuer-provided fillability; there is no automated filling, signing, filing, local caching or merger of external PDFs in this release. The six additional source-oriented packs organize applicable sources and native worksheets. Individual source links remain accessible within packs. Mixed selections cannot silently drop a controlled form: staff may explicitly retain the printable native subset, then open the original sources individually. Existing native fillable forms, existing owning workflows, authorization and archive rules are unchanged. No database migration or new external integration is required.
