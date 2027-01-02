# TMS Forms & Documents — Implementation Source of Truth

**Product:** Time Motor Sales Dispatch Board  
**Version:** 2.0.0  
**Date:** 2027-01-01  
**Owner:** Time Motor Sales / General Manager  
**Status:** Revision 2.0 prepared for owner adoption before implementation; prior approved document designs remain in force. No implementation or release implied.  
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
- The five contextual views are **Frequently Used**, **All Forms**, **Print Packs**, **Saved Documents**, and **Supplies & Resources**. Default to Frequently Used; global form search remains available. See the binding revision 2.0 contract below.
- On Vehicle Details, show a recognizable Forms & Documents action near Capture/Acquisition & Intake, not buried solely in the overflow menu; overflow may repeat it on constrained widths.
- In the selected Inventory unit worklist, add Forms & Documents to the existing horizontal vehicle links (alongside Vehicle journey).
- Expose the same context-aware tool from Acquisition & Intake, Recon/Repair Workbench, Customer 360, Retail DMS and Inventory Console as appropriate; retain existing primary actions.
- A central catalog entry may browse blank or context-independent forms; vehicle-specific output must select/confirm a vehicle first. Settings contains template and shared pack administration for authorized roles.
- Preserve return origin, vehicle ID, deal/repair context where applicable, and existing navigation. Never infer a customer from a name or assume an active deal solely because a VIN matches.

## 4. Compact interaction contract

Desktop: a focused existing tool surface using TMS design tokens. Use a narrow vehicle context header (year/make/model, color where recorded, stock; VIN when needed), a single search/filter toolbar and a dense list that expands down the page. Use ordinary page scrolling, not an inner vertical scroll or pinned action strip. On smaller widths, use a full-screen sheet or responsive page with accessible labels; preserve selection, keyboard focus, error feedback and return navigation. Do not copy proprietary UI artwork, trade dress or document text.

Default list: approximately 15-25 frequently used and lifecycle-relevant forms, with the full register available in All Forms; search by name, alias, form ID and category. Categories and language are compact filters. Show form name, category and language in the default list; form ID, revision, type, provider, jurisdiction, signature support and actual availability in details or optional columns. Select with checkboxes; allow one or many forms, with visible count and clear selection. Selecting a pack expands its members for review, and staff can adjust that selection without changing the saved pack. No forced filtering or category navigation.

Compact in-flow action row near the selection: **Preview | Fill PDF | Download PDF | Print | Save copy**, with **Save as Print Pack** when authorized. Preview shows the exact selected form sequence, vehicle context and required inputs. The PDF/print output must match preview and must not include application chrome or unintended internal information. In the Saved documents view, provide open/download and existing authorized capture/upload/review actions; do not duplicate storage. A failed operation must preserve selections and entered values, explain the actionable cause and permit a safe retry.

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

## 15. Hybrid dealership document library — revision 2.0 (2027-01-01)

### 15.1 Scope and governing precedence

The owner-approved direction is to retain the entire useful catalog and improve its practical organization, not to build another dashboard. The five mutually reinforcing pillars are daily usability, enterprise-quality TMS originals, comprehensive Minnesota and federal references, lifecycle print packs, and an automotive supplies/resource directory.

This revision governs presentation, discovery, source classification, and catalog growth. Where an older paragraph differs, this revision prevails. Historical coverage counts describe past implementation stages, not current inventory counts. All prior security, approved-document, legal, rendering, archival, and workflow boundaries remain in force. This is a refinement of the existing mini-application, not a replacement system.

Baseline for implementation: operational branch codex/general-operational-refinement, commit 6ccf97548344f49f8befdaf683061757a26a9a44. The existing register includes 23 built-in print packs, 17 underlying categories, and an expanded external-source register (56 entries, including direct PDFs, guidance, portals, secure originals, and industry references). Source records that match existing IDs may enrich those records rather than add new forms. Determine exact live counts from the canonical register at implementation time. Do not remove entries, renumber stable IDs, change the approved PDF designs, or invalidate saved document or custom-pack references merely to reorganize the catalog.

### 15.2 Staff-facing information architecture

| View | Operational purpose and behavior |
| --- | --- |
| Frequently Used (default) | A short list of approximately 15–25 practical forms. Show store staples, relevant departmental and vehicle-stage suggestions, and staff favorites, without fabricating usage history. |
| All Forms | Complete canonical document register. Search by name, aliases, form ID, category, issuer, and source; filter by lifecycle group, category, language, source and availability when useful. Includes government documents and transparent controlled/workflow references. |
| Print Packs | Existing 23 built-ins plus existing user-created authorized packs, grouped by lifecycle and with common packs first. Review members and select only applicable documents. |
| Saved Documents | Existing authorized vehicle-linked copies; retrieve/download/print exact saved revisions. Continue to use the existing archive and access policies. |
| Supplies & Resources | A compact searchable directory of dealership suppliers, associations, official issuer libraries and reference resources. Direct source links, not fictitious print templates or a purchasing or inventory dashboard. |

Use one canonical registry and shared discovery logic. A supplier listing can be discoverable through global search, but must not masquerade as a printable form. Preserve all existing source records and links; classify and present provider-only references in the directory. Government form entries remain discoverable in All Forms and frequently used where relevant. Do not create duplicative records for another tab, category, alias, or favorite.

Search from Frequently Used must find the complete catalog, including results outside the short list, with a clear indication of the search scope. Clearing search restores the default short list. An explicit All Forms view remains available. Do not silently hide or clear selections when changing views, filters, or search terms; show selection count and allow a deliberate clear or removal of individual items.

Use a concise vehicle context, one horizontal navigation, one filter line that wraps on smaller screens, and dense rows. At rest each row has one line at normal desktop width, with name and selection, lifecycle/category, source or language/type where useful, and a truthful availability/action. Secondary metadata is an inline accessible disclosure or optional column, not a second mandatory line. On narrow screens, prioritize name and action; metadata can move into an accessible disclosure. It is acceptable for long content to wrap, not to become unreadable. Avoid a nested vertical scroll, sticky bottom bar, unnecessary horizontal scroll, dashboard cards, large empty areas, or decorative badges. Actions remain in normal document flow above or adjacent to the selection so that staff need not scroll to the end of the entire catalog to print.

### 15.3 Lifecycle organization

Retain the existing category values and stable document IDs as authoritative metadata. Add a presentation grouping, which is not a data migration. Every document has one primary group; secondary tags may improve discovery without duplication.

| Lifecycle group | Included categories and examples |
| --- | --- |
| Acquisition & Appraisal | Sourcing/appraisal, acquisition/purchase; acquisition bill of sale, trade appraisal, auction assessment, purchase worksheet |
| Intake & Transportation | Intake/custody and transport-related documents; receiving, VIN and mileage checks, keys, movement and custody |
| Title & Compliance | Title/ownership, tax/disclosure and import/special-title material; title application, lien release, official disclosures and title tracking |
| Recon & Inspection | Inspection/recon; approved existing inspection and repair workflows, vendor work, diagnosis and quality control |
| Lot & Merchandising | Marketing/frontline and lot-control tasks; window stickers, key/lot tags, pricing display, photography and readiness |
| Sale & Delivery | Reservation/test drive, sale/delivery, finance/leasing references; sales and funding documents stay in their owning workflows |
| Wholesale & Disposition | Wholesale/disposition and post-sale/archive; auction, transfer, exit, delivery/retention references |
| Management & Administration | Inventory control/audit, cost/valuation, management and dealer administration; inventory audit and cost analysis |

Industry resources form a separate directory classification, not a ninth print category. Where a record has multiple possible groups, choose according to its business purpose (for example, transport request belongs with intake even if its legacy category is acquisition). Preserve original category filters and support all legacy metadata.

### 15.4 Frequently used and favorites

Initial store staples: acquisition/intake summary, receiving report, inventory bill of sale (review draft until separately released), appraisal summary, trade appraisal, mileage/VIN verification, keys and accessories, acquisition cost summary, title application, lien release, title tracking, vehicle inspection, final QC, window sticker, key tag, applicable Buyers Guide, test drive, and delivery-oriented documents. Actual list must be audited against available IDs and allowed actions; do not claim an unavailable template is ready.

Use trusted role/department and recorded lifecycle context if already provided by the authorized server model. Do not infer access or staff identity from name, browser storage, role labels in private screenshots, or query parameters. When role or stage is unavailable, use a predictable store-default list. Department suggestions for rollout review:

- Inventory/service (Brock): receiving, appraisal, inventory cost, inspection, recon, vendor, tags, frontline release.
- Office/title (Ancilla): purchase documents, title application, reassignment source, lien release, tracking, correction, missing documents.
- Sales/marketing (Baraka): window stickers, vehicle/feature sheets, appropriate disclosure source, reservation, test drive, delivery.
- Mechanic (Walter): existing inspections, work orders, diagnosis and QC.
- Management (Eli): acquisition reviews, appraisals, cost, audit, wholesale and compliance.

These are proposed duty-based defaults, not permission grants or individual hard-coded identities. Favorites should be a simple toggle with accessible labels, stable IDs and persisted user/store scope; use an existing preference mechanism if available. If only browser-local persistence is feasible, explicitly label it device-local, isolate by authenticated scope where possible, and do not store personal/vehicle data or imply cross-device support. Favorites can be removed and never override availability. Do not build usage tracking infrastructure merely to rank forms.

### 15.5 Document source and operational actions

| Classification | Required treatment |
| --- | --- |
| TMS Original | Independently authored, purpose-specific, approved version using the TMS design standard. Native fillable or static PDF only where supported and authorized. |
| Government Official | Original issuer PDF, guidance, portal, or secure-original instructions; distinguish these subtypes explicitly. Preserve format, issuing authority, revision and any original fillable fields. |
| Licensed / Controlled | Source, purchase/license or approval path, applicable terms and restrictions. No fictional equivalent, reproduction or generated substitute. |
| Existing Workflow | Route directly to the existing document's owning operation with the correct vehicle/deal/work context; no competing duplicate. |

Status and action must correspond to actual capability: ready/draft -> select, fill or preview only as permitted; official PDF -> open PDF; guidance/portal -> open current issuer; secure original -> authorized stock instructions; workflow -> open workflow; licensed -> open supplier; approval required -> identify the approved template needed and responsible role. A failure must differentiate a broken source, server error, no vehicle, missing required input, permissions, and actual approval requirement. Never use a disabled control as the only explanation. Keep external links accessible without requiring a vehicle selection when safe. Do not send vehicle, customer or staff data to an external resource.

Keep all current Minnesota and federal entries, including title/registration, lien, ownership, dealer administration, tax, FTC Buyers Guide variants, IRS/FinCEN, federal finance models and import references. Add a clear Minnesota/Federal source filter and discoverable issuer directories. A comprehensive library means all relevant verified sources and applicability, not every government PDF regardless of purpose. Audit for gaps and verify original URLs, correct file identifiers, editions, language, link response/content and issuer authority. A direct PDF must serve the real PDF; an access-denied XML, stale link, portal, or guidance is not a verified PDF. If inaccessible, give a verified issuer landing page and a truthful status. No automatic selection of warranty terms or government filing eligibility. Source validation is required before claiming a particular form is usable; do not invent completed verification.

### 15.6 Professional TMS native document quality and gap development

The owner-approved Inventory Bill of Sale visual standard from section 14 remains the model. A new native form must solve a real staff task with the right fields, logical sections, professional TMS corporate header (logo left, tagline below; company/address/contact right), readable type, appropriate handwriting/digital space, revision/footer, and purpose-appropriate US Letter or tag/sticker design. One page when practical; continuation pages rather than clipping. Respect existing one-page work-order standards. Native editable PDF fields must save/print with values; catalog-entered values, native PDF viewer edits, and archive behavior must remain distinct as described in Editable PDF output.

Audit candidate gaps against canonical IDs and existing owning workflows before authoring. Prioritize (1) intake/receiving, appraisal, acquisition cost and document completeness; (2) deal jacket cover, lot/key/tag/sticker variations, vehicle hold/ready/sold identification, physical inventory; (3) transport/custody, recall verification, test drive departure/return, delivery checklist and internal follow-up; (4) wholesale/auction and archive. A tag or internal worksheet records observations only; it does not authorize vehicle movement, release, warranty, payment, disposition or a legal transaction. Preserve existing approved sale, lease, rental, inspection, and repair documents unchanged. Never create a new form just because a vendor has a product with a similar title.

For each proposed original, record reference product/category, intended staff/task, business outcome, overlap audit, required data fields, authoritative field sources, legal/approval classification, owner, revision, and print test. Study public product descriptions and operational concepts; independently author TMS text and design. Vendor contracts, valuation reports and proprietary templates remain licensed/controlled; no copying branded layouts, contractual language, or unauthorized downloadable assets. Approval of design does not equal legal authorization to issue or sign. Route regulated or binding agreements to the appropriate compliance/legal review.

### 15.7 Lifecycle print packs

All 23 existing built-ins and existing custom packs must remain reachable. Display common packs first: Acquisition & Intake, Appraisal, Trade-In, Recon, Frontline Release, Active Inventory, Title & Ownership, Test Drive, Wholesale, and Retail Cash Sale as applicable. More specialized packs (outside vendor, reservation, outside finance, BHPH, lease, audit, missing title, title correction, salvage/rebuilt, import, compliance, administration, archive) remain accessible in their lifecycle groups. Do not revise existing pack IDs/members solely for reordering.

Show actual native-ready, official/manual, existing workflow, and controlled/blocked members. For a mixed pack, present two clear paths: view all pack members and explicitly select the eligible native printable subset, while retaining the remaining members in an accessible checklist with source links or owning-workflow actions. Do not silently omit required members or claim the native subset constitutes a complete regulatory packet. Staff may modify task-specific selection without editing the shared pack. Creating/editing/archiving shared packs remains scoped to current permissions, audit and concurrency policies. No new pack storage unless required and approved.

### 15.8 Integrated supplies and resources

Use compact rows with provider, resource type, practical use and direct action. Maintain separate labels for shopping, learning/reference, and official sources. Record verified URL, provider/issuer, jurisdiction, category, access/rights, last review date and known constraints. Preserve existing provider entries and expand with reputable sources.

| Source | Purpose | Reference starting point |
| --- | --- | --- |
| Northland Auto Solutions / Northland Supply Store | Minnesota dealership forms, office supplies, tags, inspection and purchase paperwork; public product categories for gap research | https://northlandsupplystore.com/collections/forms-minnesota |
| Reynolds & Reynolds | Licensed LAW F&I and dealership document/supply categories; compliance/version and professional form governance benchmark | https://www.reyrey.com/document-services/law-fi-library |
| MADA | Minnesota dealer supplies and secure forms ordering; original stock when required | https://shop.mada.org/ |
| NIADA | Independent dealer education, compliance resources, state affiliate directory; identify relevant operational needs | https://niada.com/ and https://members.niada.com/aecdirectory/Find |
| NADA | Dealership management education, inventory lifecycle and operational controls benchmark | https://www.nada.org/ |
| DealerCenter | Functional document-selection, pack and print workflow benchmark; not redistribution rights | https://get.dealercenter.com/dms/ |
| Minnesota DVS / Department of Revenue | Official Minnesota documents, licensing, title/registration, tax and instructions | Existing canonical issuer source records and official directories |
| FTC / NHTSA / IRS / CFPB / EPA / CBP | Relevant federal forms and original issuer guidance | Existing canonical issuer source records and official directories |

Other reputable references already in the registry remain available, including any provider-specific terms. NIADA and NADA are industry associations; do not present them as direct retail suppliers unless a verified shop link exists. Review actual destination before release. Never automatically purchase, create a vendor account, send staff/customer data, or import a commercial form without authorization. Supplier information is for discovery, legitimate purchasing, and original-form requirements research; external availability is not a license. No new external integration, payment, or credential collection is required.

### 15.9 Implementation sequence and definition of done

Owner approves this governing revision before code changes. Implement all five pillars as one coordinated change, with internally verified steps:

1. Snapshot canonical register, IDs, existing packs, approved templates and external links, and audit current entry routes. Define acceptance fixtures and role/context availability.
2. Implement five-view navigation, lifecycle mapping, dense rows, complete search, filters and favorites/suggestions. Preserve existing control behavior and selections.
3. Organize packs, distinguish ready/manual/controlled members and preserve explicit selection plus exact PDF output.
4. Organize official entries and supplier/reference directory, review sources and correct broken or misleading links. Record missing official/licensed assets honestly.
5. Audit and implement prioritized missing native operational forms where independently authorable, preserving the existing TMS design and fillable output. Verify each new form; defer controlled documents to legitimate source/approval, not placeholders.
6. Run focused and adjacent regression tests, inspect rendered PDFs, and exercise the actual authenticated isolated application at the expected local review URL. Provide evidence and manageable remaining issues before asking the owner to approve a commit.

Observable acceptance criteria supplement section 10:

- Five views open with Frequently Used initially showing a target 15–25 rows; no dashboard, pinned footer or inner vertical clipping. At normal desktop width aim for one compact row per form; verify mobile and zoom, keyboard, and focus.
- From vehicle details/worklist, common ready forms are reachable in ideally 2–3 deliberate actions, excluding required input or approval; no claim of elapsed-time improvement without a measured staff test.
- All prior stable form IDs and 23 built-in pack IDs remain reachable; exact existing pack membership and saved document links survive. Registry completeness tests prove no loss, duplicates or hidden official sources. Global search finds rare form IDs, aliases and issuers, even from the daily view.
- Staff favorites are retained within documented scope; unrelated user/store scope cannot see preferences if account-scoped. Role/lifecycle suggestions are advisory and cannot expose restricted output. Missing context uses safe defaults.
- Representative native form (including editable worksheet and bill of sale draft) preview, Fill PDF, download and print match vehicle/inputs and remain usable. Confirm manual handwriting spaces, populated digital values, overflow/continuation, draft warning, and saved-copy behavior. Do not rely on UI mocks alone.
- Ready-only and mixed packs retain all members; explicit printable subset works without blocking on nonprintable members; manual/official/controlled paths remain visible with actual actions. No silent omission or false complete packet status.
- Verify representative Minnesota title and lien-release source, applicable FTC Buyers Guide variants, federal specialized form and supplier links against the actual source. Record HTTP/file validation or external access limitation. Never report an inaccessible PDF as passed.
- Existing sales, recon, title, rental, lease, repair, document archive and authorization behavior is preserved. Verify forbidden direct API requests cannot issue or reveal restricted data. No feature/profile change may inadvertently enable external messaging, government filing, signatures or purchasing.
- Test the actual operational checkout and isolated sample vehicle, not a separate visual mockup or stale server. Report test outcomes, exact revision/diff, genuine PDF examples and any source/approval/test limitations. Owner review precedes commit; push and deployment require separate authorization.

### 15.10 Change and ownership record

Revision 2.0 changes the organization and discovery of the catalog, not the approved design of the TMS originals or the legal state of any template. The General Manager owns the governing specification and approves changes. Department owners validate day-to-day usefulness; authorized compliance/legal personnel determine applicability of regulated forms. Engineering maintains stable IDs, template versions, source evidence, safeguards and regression tests. New candidate forms must be reviewed for duplication, authorization and usefulness prior to inclusion.

Source basis: prior owner-supplied DealerCenter examples, public DealerCenter help, supplier public product categories, MADA/NIADA/NADA official resource descriptions, and the committed TMS registry inspected at 6ccf9754. These establish benchmark direction but do not prove rights to reproduce or live availability of every source. This specification is ready for owner review; implementation, application tests, source revalidation and deployment are not completed by this documentation change.

## Revision 2.0 implementation evidence

- Source register audit checked issuer content by public retrieval, not the authenticated local application. Minnesota PS2000A and PS2017, both English and Spanish three-page FTC originals, IRS Form 8300, EPA 3520-1 and MN ST3 returned application/pdf. Most other DVS PDF links returned PDFs. Direct demo/in-transit plate, dealer new-license checklist and workers compensation certification URLs could not be independently reopened; retained original links labeled as not reverified, with the verified DVS dealer guide as recovery. No alternate forms or statutory eligibility invented.
- Supplier references confirmed: Northland Minnesota collection, MADA shop and secure reassignment stock, Reynolds LAW library, NIADA, NADA vehicle inventory management training. These are sources for legitimate purchasing or knowledge, not licenses.
- Three original internal gap documents: Inventory deal jacket cover (acquisition/filing completeness, not a second deal archive); Internal lot hold observation tag (not an instruction or authorization to create/release a hold); Auction arbitration evidence worksheet (internal observations, evidence and follow-up, not a filing or contract). Native render paths and current authorization are reused. All existing IDs and pack memberships retained. New templates covered by static/AcroForm all-native regression loops.
- Favorites store stable IDs only, scoped to a hash of authenticated account and known organization on this device; browser storage failure falls back to session. Role suggestions use trusted server-supplied roles. Historical cycle is the only available trusted stage signal; no guessed stage.
- Local review evidence: targeted + adjacent suite 190 passed in 9 files; TypeScript no-emit pass, focused ESLint pass. Actual authenticated browser review, live PDF printing and archive persistence not run: isolated database listener not responding; port 55482 conflicting; alternate fixture start did not produce a responsive connection. No production data accessed, no unknown process stopped. Second-agent review findings addressed; owner review is still required before commit or deployment.

## Blank-template preview and optional prefill

The central catalog is a document access point, not a compulsory vehicle-selection workflow. Authorized staff may select eligible native TMS templates (or the eligible native members of a pack) and use **Preview blank** or **Fill blank PDF** without choosing a vehicle. Preview renders in the application; print and download are separate explicit actions. Blank PDFs leave transaction/vehicle facts and editable values blank, retain the approved document design and draft markings, and are not saved or attached to inventory. Vehicle selection is only necessary for contextual prefill, validation and vehicle archive actions.

Blank rendering applies the existing role, rollout and restricted-output safeguards at the organization-level template scope; it does not issue a document, create a vehicle, or validate a transaction. Official originals remain linked to the issuer; controlled, provider-dependent and existing workflow-owned documents retain their current sources and availability. A mixed selection cannot silently omit unavailable members.

Acceptance: select the consignment review draft without a vehicle, preview it without a print dialog, then optionally open a fillable copy, download or print. Verify that the review warning survives, missing transaction data is not fabricated, no inventory or archive records are created, and the existing vehicle-specific output path still operates.

Benchmark: Adobe Acrobat separates [interactive form completion](https://helpx.adobe.com/acrobat/desktop/work-with-pdf-forms/fill-sign-forms/fill-sign.html) from [printing](https://helpx.adobe.com/uk/acrobat/desktop/work-with-pdf-forms/share-forms/print-forms.html); TMS retains that separation while rendering its own approved templates.
