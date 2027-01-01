import { INVENTORY_EXTERNAL_SOURCES, type InventoryExternalKind, type InventorySourceGroup } from "./inventory-forms-sources";

/** The canonical inventory forms register. Only original TMS operational forms are renderable. */
export type InventoryFormStatus = "ready" | "workflow" | "approval" | "provider";
export type InventoryFormField = { key: string; label: string; required?: boolean };
export type InventoryFormCategory = string;
export type InventoryForm = {
  id: string; label: string; category: InventoryFormCategory; language: string;
  version: string; status: InventoryFormStatus; source: string;
  fields: InventoryFormField[]; hrefKind?: string; type: string;
  sensitivity: "internal" | "public" | "restricted"; jurisdiction: string;
  aliases: string[]; signatureCapability: "none" | "workflow"; applicableContext: "vehicle";
  layout?: "worksheet" | "sticker" | "tag" | "billOfSale";
  reviewOnly?: boolean; sourceUrl?: string; sourceKind?: InventoryExternalKind; sourceGroup?: InventorySourceGroup; sourceAgency?: string; sourceFormId?: string; sourceCheckedOn?: string;
};
export const INVENTORY_FORM_CATEGORIES = [
  "Sourcing & appraisal","Acquisition & purchase","Intake & custody","Title & ownership",
  "Inspection & recon","Cost & valuation","Marketing & frontline","Inventory control",
  "Reservations & test drives","Sale & delivery","Wholesale & disposition","Post-sale & archive",
  "Tax & compliance","Finance & leasing","Import & special titles","Dealership administration","Industry resources",
] as const;
export const INVENTORY_FORMS: InventoryForm[] = [];
/** Compact declarative rows: id | title | route, source or semicolon-separated inputs. */
function group(category: number, status: InventoryFormStatus, rows: string, opts: Partial<InventoryForm> = {}) {
  for (const row of rows.trim().split("\n")) {
    const [id,label,detail] = row.trim().split("|");
    const fields = status === "ready" ? (detail || "").split(";").filter(Boolean).map((label,i) => ({key: `field${i+1}`, label})) : [];
    INVENTORY_FORMS.push({id,label,category: INVENTORY_FORM_CATEGORIES[category],language:"English",
      version:status==="ready"?"1.0":"Unverified",status,fields,
      source:status==="ready"?"TMS original operational template":status==="workflow"?"Existing Dispatch Board workflow":detail || "Approved source required",
      type:status==="ready"?"Worksheet":status==="workflow"?"Workflow":status==="approval"?"Controlled form":"Licensed document",
      sensitivity:"internal",jurisdiction:"TMS",aliases:[],signatureCapability:status==="workflow"?"workflow":"none",
      applicableContext:"vehicle",...(status==="workflow"?{hrefKind:detail}:{}),...opts});
  }
}
group(0,"ready",`
appraisal-summary|Appraisal summary|Appraiser;Exterior condition;Interior condition;Mechanical findings;Estimated repairs;Valuation reasoning;Recommendation
trade-appraisal|Trade-in appraisal worksheet|Appraiser;Trade condition;Known defects;Mileage verified by;Trade value estimate;Recommendation
auction-appraisal|Auction appraisal worksheet|Auction and run number;Appraiser;Condition observations;Fees estimate;Repair allowance;Bid decision
mechanical-appraisal|Mechanical appraisal worksheet|Inspector;Engine and driveline observations;Brakes and tires;Electrical findings;Road test findings;Repair estimate
body-appraisal|Body condition appraisal worksheet|Inspector;Exterior damage;Paint and panel findings;Glass and lights;Preexisting repairs;Repair estimate
recon-cost-estimate|Recon estimate worksheet|Prepared by;Mechanical estimate;Body estimate;Detailing estimate;Parts estimate;Contingency;Total estimated cost
comparables|Comparable market worksheet|Researcher;Market and date;Comparable 1 and asking price;Comparable 2 and asking price;Comparable 3 and asking price;Adjustments;Conclusion
maximum-purchase|Maximum purchase price worksheet|Target retail;Desired margin;Estimated recon;Fees and transport;Maximum bid;Reviewer
retail-valuation|Retail valuation worksheet|Valuation source and date;Adjustments;Estimated retail value;Reviewer
wholesale-valuation|Wholesale valuation worksheet|Valuation source and date;Condition adjustment;Estimated wholesale value;Reviewer
purchase-approval|Purchase approval review worksheet|Requested by;Proposed amount;Budget confirmation;Review decision;Reviewed by
history-cover|History report cover sheet|Report provider;Report date;Reference;Recorded issues;Reviewer;Attach actual report separately
auction-run-list|Auction run notes|Auction and date;Lane and run;Target units;Bid limits;Outcome
acquisition-decision|Acquisition decision summary|Decision maker;Acquisition channel;Reasoning;Risk assessment;Decision;Next action
`);
group(0,"workflow",`purchase-offer|Purchase offer|acquisition`);
group(1,"approval",`
purchase-agreement|Vehicle purchase agreement|Approved agreement required
inventory-bill-sale|Inventory bill of sale|Approved bill of sale required
dealer-invoice|Dealer invoice|Approved invoicing source required
private-party-purchase|Private-party purchase agreement|Approved contract required
consignment-agreement|Consignment agreement|Approved contract required
payment-authorization|Payment authorization|Approved payment authorization required
payoff-authorization|Payoff authorization|Approved authorization required
lien-payoff|Lien payoff|Approved lender documentation required
`,{sensitivity:"restricted"});
group(1,"workflow",`
wholesale-po|Wholesale purchase order|wholesale
trade-acquisition|Trade-in acquisition|acquisition
auction-receipt|Auction receipt|acquisition
consignment-intake|Consignment intake|acquisition
`);
group(1,"ready",`
seller-info|Seller information worksheet|Seller reference;Contact channel;Purchase reference;Identity verification status;Follow-up
acquisition-cost-summary|Acquisition cost summary|Prepared by;Purchase amount;Auction charges;Transport;Other costs;Total reconciled cost
transport-request|Transport request worksheet|Requested by;Pickup location;Delivery location;Carrier;Requested date;Instructions
transport-receipt|Transport receipt worksheet|Carrier;Delivery date;Received by;Keys received;Documents received;Exceptions
transport-condition|Transport condition worksheet|Inspector;Pickup condition;Delivery condition;New damage observed;Photo reference;Follow-up
`,{sensitivity:"restricted"});
group(2,"ready",`
intake-summary|Acquisition/intake summary|Received by;Arrival date;Seller or purchase reference;Arrival location;Open issues
receiving-report|Receiving report|Received by;Arrival date;Carrier or source;Condition on receipt;Items received;Exceptions
arrival-condition|Arrival damage and condition worksheet|Inspector;Exterior findings;Interior findings;Mechanical findings;Damage reference;Photo reference;Next action
vin-verification|VIN verification worksheet|Observed VIN;VIN source;Verification performed by;Discrepancies;Follow-up
mileage-worksheet|Mileage verification worksheet|Observed mileage;Mileage units;Source;Recorded by;Discrepancies;Follow-up
key-accessory-checklist|Keys and accessories checklist|Keys count;Remotes count;Owner manual;Spare tire or repair kit;Accessories present;Missing items
property-receipt|Property receipt worksheet|Received by;Personal property description;Storage reference;Return arrangements;Notes
custody-ack|Custody handoff worksheet|Released by;Received by;Date;Location;Items handed over;Exceptions
missing-docs|Missing documents checklist|Required item;Requested from;Date requested;Due date;Follow-up;Resolution
stock-identification|Stock identification worksheet|Stock reference;VIN verified;Location;Key reference;Checked by
`);
group(2,"ready",`
key-tag|Key tag|Key reference
windshield-tag|Windshield inventory tag|Lot location
lot-tag|Lot identification tag|Lot location
`,{type:"Tag",layout:"tag"});
group(2,"workflow",`transfer-authorization|Vehicle transfer authorization|inventory`);
group(3,"approval",`
mn-title-registration|Minnesota title and registration application|Minnesota DVS approved form required
dealer-reassignment|Dealer reassignment|Applicable approved title document required
odometer-disclosure|Odometer disclosure|Applicable approved odometer document required
power-attorney|Power of attorney|Applicable approved document required
lien-release|Lien release|Approved lienholder document required
title-brand-disclosure|Title branding disclosure|Applicable approved disclosure required
prior-damage-disclosure|Prior damage disclosure|Applicable approved disclosure required
title-release-authorization|Ownership release authorization|Approved authorization required
`,{jurisdiction:"Applicable jurisdiction",sensitivity:"restricted"});
group(3,"ready",`
title-receipt|Title receipt worksheet|Received by;Date received;Document reference;Storage reference;Missing items
missing-title|Missing/duplicate title checklist|Missing document;Responsible party;Request date;Due date;Status;Follow-up
title-tracking|Title tracking worksheet|Document reference;Current custodian;Current status;Due date;Next action
title-correction|Title correction worksheet|Document reference;Observed issue;Requested correction;Contact;Status
ownership-verification|Ownership verification worksheet|Document sources reviewed;Registered party reference;Lien information reference;Discrepancies;Reviewer
out-state-title|Out-of-state title checklist|State of origin;Title reference;Lien documentation;Required follow-up;Assigned reviewer
`,{sensitivity:"restricted"});

group(4,"workflow",`
vehicle-inspection|TMS Vehicle Inspection Checklist|inspection
recon-work-order|TMS Recon Work Order|recon
repair-work-order|TMS Repair Work Order|recon
parts-request|Parts request|parts
parts-po|Parts purchase order|parts
parts-receipt|Parts receipt|parts
vendor-authorization|Outside vendor authorization|vendor
vendor-custody|Outside vendor custody|vendor
vendor-completion|Outside vendor completion|vendor
supplemental-repair|Supplemental repair request|recon
final-qc|Final quality control|recon
recon-completion|Recon completion|recon
`);
group(4,"ready",`
diagnosis|Diagnosis worksheet|Technician;Reported symptom;Inspection findings;Diagnostic code;Recommended repair;Next action
mechanical-estimate|Mechanical estimate worksheet|Technician;Repair scope;Parts estimate;Labor estimate;Other charges;Total estimate
body-estimate|Body estimate worksheet|Estimator;Affected panels;Proposed repair;Parts estimate;Labor estimate;Total estimate
technician-worksheet|Technician worksheet|Technician;Work assigned;Work performed;Measurements;Parts reference;Open items
detailing-checklist|Detailing checklist|Assigned to;Exterior wash and finish;Interior cleaning;Glass and mirrors;Odor and stains;Unresolved items
road-test|Road test worksheet|Driver;Date and route;Starting mileage;Ending mileage;Steering/braking observations;Driveline findings;Exceptions
recall-review|Recall review worksheet|Reviewer;Date checked;Source reference;Open recall details;Next action
structural-inspection|Structural condition worksheet|Inspector;Structural areas reviewed;Damage observations;Measurement/reference;Escalation
`);
group(5,"ready",`
investment-summary|Vehicle investment summary|Prepared by;Acquisition costs;Recon costs;Other costs;Total recorded investment
detailed-cost-sheet|Detailed cost worksheet|Purchase amount;Transport;Fees;Mechanical parts and labor;Body parts and labor;Detailing;Additional costs;Total
one-page-cost-sheet|One-page cost worksheet|Purchase amount;Recon amount;Other incurred costs;Total incurred;Separate estimates
acquisition-cost|Acquisition cost worksheet|Purchase amount;Auction fees;Transport;Tax/other charges;Total
recon-cost|Recon cost worksheet|Mechanical cost;Body cost;Detailing cost;Parts cost;Outside vendor cost;Total
cost-approval|Cost approval review worksheet|Request;Cost basis;Budget impact;Reviewer;Decision notes
carrying-cost|Carrying cost worksheet|Days held;Financing cost;Storage cost;Insurance allocation;Other costs;Total
retail-pricing|Retail pricing worksheet|Proposed selling amount;Market rationale;Target gross;Reviewer;Decision notes
price-adjustment|Price adjustment worksheet|Current amount;Proposed amount;Reason;Reviewer;Decision notes
market-comparables|Market comparison worksheet|Source/date;Comparable 1;Comparable 2;Comparable 3;Adjustments;Suggested price
expected-gross|Expected gross profit worksheet|Expected sale proceeds;Estimated investment;Projected gross;Assumptions
actual-gross|Actual gross profit worksheet|Recorded sale proceeds;Recorded investment;Recorded gross;Reconciled by
write-down|Write-down review worksheet|Current investment;Proposed write-down;Reason;Reviewed by;Decision notes
`,{sensitivity:"restricted"});
group(5,"provider",`
black-book|Black Book valuation booksheet|Licensed Black Book report required
black-book-retail|Black Book retail appraisal|Licensed Black Book report required
black-book-wholesale|Black Book wholesale appraisal|Licensed Black Book report required
kbb-trade|Kelley trade booksheet|Licensed Kelley Blue Book report required
kbb-lending|Kelley lending booksheet|Licensed Kelley Blue Book report required
kbb-listing|Kelley typical listing booksheet|Licensed Kelley Blue Book report required
jd-power|J.D. Power valuation booksheet|Licensed J.D. Power report required
jd-power-loan|J.D. Power loan booksheet|Licensed J.D. Power report required
jd-power-retail|J.D. Power retail booksheet|Licensed J.D. Power report required
`,{sensitivity:"restricted"});
group(6,"ready",`
window-standard|Standard window sticker|
window-premium|Premium window sticker|
window-compact|Compact window sticker|
feature-sheet|Vehicle feature sheet|
promo-flyer|Promotional flyer|
price-sheet|Price sheet|
windshield-display|Windshield price display|
`,{type:"Presentation",layout:"sticker",sensitivity:"public"});
group(6,"ready",`mirror-hanger|Mirror hanger tag|Tag note`,{type:"Tag",layout:"tag",sensitivity:"public"});
group(6,"workflow",`
reserved-tag|Reserved vehicle tag|reservation
sold-tag|Sold vehicle tag|sale
listing-proof|Listing publication proof|marketing
frontline-release|Frontline release approval|marketing
`);
group(6,"approval",`
buyers-guide|FTC Buyers Guide (English)|Official applicable FTC form required
buyers-guide-implied|FTC Buyers Guide - implied warranty (English)|Official applicable FTC form required
`,{jurisdiction:"U.S. FTC",sensitivity:"public"});
group(6,"approval",`
buyers-guide-es|FTC Buyers Guide (Spanish)|Official applicable FTC Spanish form required
buyers-guide-implied-es|FTC Buyers Guide - implied warranty (Spanish)|Official applicable FTC Spanish form required
`,{jurisdiction:"U.S. FTC",language:"Spanish",sensitivity:"public"});
group(6,"ready",`
photo-checklist|Photography checklist|Photographer;Photo set reviewed;Exterior coverage;Interior coverage;Key features;Retakes needed
marketing-readiness|Marketing readiness worksheet|Reviewer;Identity and details reviewed;Price reviewed;Photos reviewed;Listing text reviewed;Open issues
`);
group(6,"provider",`
kbb-window|Kelley branded window sticker|Licensed Kelley Blue Book template required
jd-power-window|J.D. Power branded window sticker|Licensed J.D. Power template required
`,{sensitivity:"public"});
group(7,"ready",`
physical-inventory|Physical inventory verification|Verified by;Verification date;Observed location;Stock reference;Keys present;Discrepancies
daily-lot-list|Daily lot check worksheet|Checked by;Date;Lot location;Vehicle present;Condition noted;Follow-up
aging-action-plan|Aging inventory action worksheet|Review date;Age in stock;Reason for aging;Proposed action;Owner;Due date
department-handoff|Department handoff worksheet|Departing department;Receiving department;Released by;Received by;Open items
movement-log|Vehicle movement log|Moved by;Date and time;From;To;Reason;Key custody
key-control|Key control worksheet|Key identifier;Released by;Received by;Date and time;Return reference
inventory-discrepancy|Inventory discrepancy report|Observed by;Observation;Expected record;Reference;Corrective action
hold-release-review|Hold/release review worksheet|Hold reason;Current restrictions;Evidence reviewed;Reviewer;Next action
`);
group(7,"workflow",`location-transfer|Location transfer|inventory`);
group(7,"approval",`
employee-loan|Employee use authorization|Approved vehicle use authorization required
borrowed-vehicle|Borrowed vehicle agreement|Approved contract required
`);
group(8,"approval",`
reservation-agreement|Reservation agreement|Approved agreement required
test-drive-agreement|Test drive agreement|Approved agreement required
condition-ack|Test drive condition acknowledgment|Approved document required
demo-authorization|Demonstration authorization|Approved authorization required
return-ack|Test drive return acknowledgment|Approved document required
`,{sensitivity:"restricted"});
group(8,"workflow",`
deposit-receipt|Deposit receipt or acknowledgment|reservation
reservation-cancel|Reservation cancellation|reservation
refund-authorization|Refund authorization|reservation
test-drive-departure|Test drive departure|testDrive
test-drive-return|Test drive return|testDrive
`);
group(9,"workflow",`
retail-sales-agreement|Retail sales agreement|sale
sale-bill|Retail bill of sale|sale
we-owe|We Owe / You Owe|sale
trade-acknowledgment|Trade acknowledgment|sale
`);
group(9,"approval",`
warranty-disclosure|Warranty disclosure|Approved applicable disclosure required
as-is-disclosure|As-is disclosure|Approved applicable disclosure required
sale-condition-disclosure|Sale condition disclosure|Approved applicable disclosure required
temporary-registration|Temporary registration documents|Applicable authorized registration documents required
delivery-acceptance|Delivery acceptance|Approved customer acknowledgment required
delivery-mileage|Delivery mileage disclosure|Applicable approved disclosure required
privacy-notice|Privacy notice|Approved applicable notice required
outside-finance-contract|Outside financing documents|Approved lender-specific documents required
bhph-contract|BHPH contract and required disclosures|Approved finance documents required
lease-contract|Lease agreement and required disclosures|Approved lease documents required
`,{sensitivity:"restricted"});
group(9,"ready",`
delivery-inspection|Delivery inspection worksheet|Inspector;Date;Cleanliness;Keys and accessories;Open damage or defects;Items to resolve
insurance-checklist|Insurance verification checklist|Reviewed by;Verification reference;Coverage start date;Outstanding items
closing-checklist|Closing preparation checklist|Prepared by;Transaction reference;Required documents reviewed;Payment method verified;Outstanding conditions
`,{sensitivity:"restricted"});
group(10,"workflow",`
wholesale-agreement|Wholesale agreement|wholesale
wholesale-bill-sale|Wholesale bill of sale|wholesale
auction-consignment|Auction consignment|wholesale
dealer-transfer|Dealer transfer|inventory
auction-settlement|Auction settlement|wholesale
salvage-disposition|Salvage disposition|wholesale
write-off|Write-off authorization|wholesale
trade-out|Trade-out|wholesale
release-acknowledgment|Disposition release acknowledgment|wholesale
`);
group(10,"approval",`wholesale-condition|Wholesale condition disclosure|Approved applicable disclosure required`);
group(10,"ready",`
disposition-summary|Disposition summary worksheet|Prepared by;Disposition channel;Transaction reference;Date;Open items;Next action
listing-removal|Listing removal checklist|Reviewed by;Dealership site;Marketplace feeds;Social listings;Removal verified on;Outstanding channels
`);
group(11,"ready",`
lifecycle-report|Vehicle lifecycle summary worksheet|Prepared by;Acquisition reference;Recon summary;Release date;Disposition reference;Open issues
document-index|Document index worksheet|Prepared by;Acquisition documents;Title documents;Recon documents;Sale or disposition documents;Missing documents
title-delivery|Title delivery tracking worksheet|Recipient reference;Delivery method;Sent date;Delivery confirmation reference;Outstanding action
exception-report|Post-sale exception report|Reported by;Issue;Reference;Assigned owner;Due date;Resolution
return-intake|Return intake worksheet|Received by;Date;Return reference;Observed condition;Keys and documents;Next action
reactivation-review|Reactivation review worksheet|Reviewer;Reason for return;Title verification;Condition review;Open issues;Next action
archive-checklist|Archive checklist|Prepared by;Documents indexed;Open obligations reviewed;Exceptions noted;Archive reference
`);
group(11,"workflow",`
post-sale-investment|Investment and profit summary|pricing
delivery-acknowledgment|Delivery acknowledgment|sale
outstanding-we-owe|Outstanding We Owe|sale
post-sale-repair|Post-sale repair authorization|recon
`);

// Original operational additions; no change to existing workflow or approval state.
group(2,"ready",`inventory-deal-jacket|Inventory deal jacket cover|Prepared by;Acquisition source / reference;Assigned owner;Physical jacket location;Documents present;Missing documents and next action`);
group(6,"ready",`lot-hold-tag|Internal lot hold observation tag|Recorded hold reference;Contact / responsible department`,{type:"Tag",layout:"tag"});
group(10,"ready",`auction-arbitration-evidence|Auction arbitration evidence worksheet|Auction and transaction reference;Date observed;Observed discrepancy;Evidence reference;Auction contact;Reported deadline;Follow-up and response`,{sensitivity:"restricted"});

// The baseline was approved as a design, not as an executed legal agreement.
const acquisitionBill = INVENTORY_FORMS.find(form => form.id === "inventory-bill-sale")!;
Object.assign(acquisitionBill, {
  status: "ready", version: "0.1-review", type: "Review draft", source: "TMS acquisition bill of sale - owner-approved design; legal release pending",
  layout: "billOfSale", reviewOnly: true, fields: [
    {key:"acq_date",label:"Acquisition date (if different from recorded date)"},
    {key:"purchase_price",label:"Total purchase price"},
    {key:"payment_method",label:"Payment method"},
    {key:"payment_reference",label:"Check / transaction reference"},
    {key:"amount_received",label:"Amount received by seller"},
    {key:"payment_status",label:"Payment status / terms"},
    {key:"delivery",label:"Delivery / possession"},
    {key:"seller_1",label:"Seller / legal owner 1"},
    {key:"seller_1_address",label:"Seller 1 street address, city, state, ZIP"},
    {key:"seller_dealer_number",label:"Seller dealer number (if applicable)"},
    {key:"seller_2",label:"Seller / legal owner 2 (if applicable)"},
    {key:"seller_2_address",label:"Seller 2 street address, city, state, ZIP"},
    {key:"body_style",label:"Body style"},
    {key:"plate",label:"Plate number"},
    {key:"reg_state",label:"Registration state"},
    {key:"title_no",label:"Title number (if available)"},
    {key:"title_state",label:"Title state"},
    {key:"title_brand",label:"Title brand / status"},
    {key:"odometer",label:"Odometer at acquisition (do not use today's mileage)"},
    {key:"mileage_status",label:"Mileage status / evidence"},
    {key:"lien_status",label:"Lien status"},
    {key:"lienholder",label:"Lienholder"},
    {key:"payoff_reference",label:"Payoff reference"},
    {key:"payoff_amount",label:"Payoff amount"},
    {key:"payoff_valid",label:"Payoff valid through"},
    {key:"payoff_terms",label:"Payment / lien-release instructions"},
    {key:"seller_1_print",label:"Seller 1 printed name"},
    {key:"seller_2_print",label:"Seller 2 printed name"},
    {key:"buyer_rep",label:"Authorized dealer representative / capacity"}
  ],
} satisfies Partial<InventoryForm>);
// Source-specific consignment review worksheet is never the executed agreement.
group(1,"ready",`consignment-acquisition-review|Consignment agreement - review draft|All owners (names, addresses, phones);All dealers (names, addresses, phones, licenses);Agreement begins;Agreement ends;Body style;Plate;Registration state;Title number;Title state;Odometer at signing / exception reference;Sale terms and permitted price;Dealer compensation calculation;Insurance responsible party;Insurer;Policy number;Title custodian;Signed agreement reference;Owner copies reference;Return arrangements / follow-up`,{sensitivity:"restricted",reviewOnly:true,version:"0.1-review",type:"Review draft",jurisdiction:"MN",source:"TMS review worksheet based on MN Rule 7400.5300; actual signed agreement required"});
// External blank forms and references remain outside the native renderer.
for (const external of INVENTORY_EXTERNAL_SOURCES) {
  let form = INVENTORY_FORMS.find(item=>item.id===external.id);
  if (!form) {
    form = {id:external.id,label:external.label ?? external.id,category:external.category ?? "Industry resources",language:external.language ?? "English",
      status:external.group==="Industry"?"provider":"approval",version:"Check issuer",source:"",fields:[],type:"Controlled form",
      sensitivity:external.public?"public":"restricted",jurisdiction:external.group,aliases:[],signatureCapability:"none",applicableContext:"vehicle"};
    INVENTORY_FORMS.push(form);
  }
  // Any future collision with a native or owning-workflow document is a catalog error, not an overwrite.
  if (form.status==="ready" || form.status==="workflow") throw Error("External source cannot replace TMS document: "+form.id);
  Object.assign(form,{sourceUrl:external.url,sourceKind:external.kind,sourceGroup:external.group,sourceAgency:external.agency,
    sourceFormId:external.formId,sourceCheckedOn:"2027-01-01",source:external.notes,version:external.revision ?? "Check issuer",
    type:external.kind==="official-pdf"?"Official form":external.kind==="secure-original"?"Secure form":external.kind==="licensed-catalog"?"Licensed catalog":"Source reference",
    jurisdiction:external.group==="Minnesota"?"Minnesota":external.group==="Federal"?"United States":"Provider"});
}
export function inventoryFormSourceGroup(form:InventoryForm):InventorySourceGroup {
  return form.sourceGroup ?? (form.status==="ready"?"TMS":form.status==="workflow"?"Existing workflow":form.status==="provider"?"Industry":"Controlled");
}
export const INVENTORY_FORM_SOURCE_GROUPS: readonly InventorySourceGroup[] = ["Minnesota","Federal","TMS","Existing workflow","Industry","Controlled"];
const presentationFields: Record<string, string[]> = {
  "window-standard": ["Verified equipment / features"],
  "window-premium": ["Verified highlights", "Verified equipment"],
  "window-compact": ["Verified highlights"],
  "feature-sheet": ["Verified exterior features", "Verified interior features", "Verified equipment"],
  "promo-flyer": ["Verified highlights", "Confirmed promotion terms"],
  "price-sheet": ["Confirmed pricing notes"],
};
for (const form of INVENTORY_FORMS) {
  if (form.layout === "sticker") {
    form.fields = (presentationFields[form.id] || []).map((label, i) => ({key: "field" + (i+1), label}));
    if (form.id !== "feature-sheet") form.fields.unshift({key:"asking_price", label:"Confirmed asking price (USD; optional)"});
  }
}
// Version stamps identify the new purpose-built native documents, and never revise existing provider/workflow forms.
for (const form of INVENTORY_FORMS) {
  if (form.status === "ready" && !form.reviewOnly) {
    form.version = "2.0";
    form.source = "TMS document standard - original operational template";
  }
}
const commonAliases: Record<string, string[]> = { "inventory-bill-sale": ["bill of sale inv"], "trade-appraisal": ["trade-in appraisal"], "key-tag": ["key label"], "mirror-hanger": ["hang tag", "hanger tag"], "window-standard": ["non-book window sticker", "window label"], "buyers-guide": ["buyer guide", "FTC disclosure"], "we-owe": ["you owe", "due bill"], "one-page-cost-sheet": ["vehicle cost AS one page"], "detailed-cost-sheet": ["vehicle cost adds with details"], "vehicle-inspection": ["vehicle inspection form"], "structural-inspection": ["vehicle structural damage"], "odometer-disclosure": ["odometer disclosure inv"], "retail-sales-agreement": ["vehicle sales agreement"] };
for (const form of INVENTORY_FORMS) form.aliases = [...(commonAliases[form.id] || []), ...(form.sourceFormId?[form.sourceFormId]:[]), ...(form.id==="mn-reconstruction"?["PS2015"]:[]), ...(form.id==="mn-dealer-central-records" || form.id==="mn-dealer-electronic-records"?["PS2430","PS2440"]:[])];
// The broad catalog is a reference register; availability is never inferred from a title.
for (const form of INVENTORY_FORMS) {
  if ([0,1,3,5,8,9].some(index => INVENTORY_FORM_CATEGORIES[index] === form.category) ||
      ["mechanical-estimate","body-estimate","property-receipt","custody-ack","title-delivery","exception-report","return-intake"].includes(form.id)) {
    if (form.sensitivity !== "public") form.sensitivity = "restricted";
  }
}
export interface InventoryFormPack { id: string; label: string; ids: string[] }
export const INVENTORY_FORM_PACKS: InventoryFormPack[] = [
  {id:"acquisition-intake",label:"Acquisition & Intake",ids:["purchase-agreement","inventory-bill-sale","intake-summary","receiving-report","vin-verification","mileage-worksheet","missing-docs","mn-title-registration"]},
  {id:"appraisal",label:"Appraisal",ids:["appraisal-summary","mechanical-appraisal","body-appraisal","recon-cost-estimate","comparables","acquisition-decision"]},
  {id:"trade-in",label:"Trade-In",ids:["trade-appraisal","trade-acquisition","payoff-authorization","odometer-disclosure","title-receipt","mn-title-registration","lien-release"]},
  {id:"recon",label:"Recon",ids:["vehicle-inspection","recon-work-order","repair-work-order","diagnosis","detailing-checklist","road-test","final-qc","recon-completion"]},
  {id:"outside-vendor",label:"Outside Vendor",ids:["vendor-authorization","vendor-custody","vendor-completion","transport-condition"]},
  {id:"frontline-release",label:"Frontline Release",ids:["photo-checklist","marketing-readiness","buyers-guide","window-standard","frontline-release"]},
  {id:"active-inventory",label:"Active Inventory",ids:["physical-inventory","key-tag","window-standard","buyers-guide","marketing-readiness"]},
  {id:"title-ownership",label:"Title & Ownership",ids:["mn-title-registration","dealer-reassignment","odometer-disclosure","lien-release","title-tracking","mn-duplicate-title","mn-corrected-title","mn-ownership-correction"]},
  {id:"reservation",label:"Reservation",ids:["reservation-agreement","deposit-receipt","reserved-tag"]},
  {id:"test-drive",label:"Test Drive",ids:["test-drive-agreement","test-drive-departure","condition-ack","test-drive-return"]},
  {id:"wholesale",label:"Wholesale",ids:["wholesale-agreement","wholesale-bill-sale","wholesale-condition","disposition-summary","listing-removal","dealer-reassignment","odometer-disclosure"]},
  {id:"retail-cash",label:"Retail Cash Sale",ids:["retail-sales-agreement","sale-bill","we-owe","closing-checklist","delivery-inspection","delivery-acceptance","mn-title-registration","buyers-guide","federal-8300"]},
  {id:"outside-finance",label:"Outside Finance",ids:["retail-sales-agreement","outside-finance-contract","privacy-notice","insurance-checklist","closing-checklist","delivery-acceptance","mn-title-registration","federal-tila","federal-credit-application","federal-adverse-action","federal-risk-pricing"]},
  {id:"bhph",label:"BHPH",ids:["retail-sales-agreement","bhph-contract","privacy-notice","insurance-checklist","closing-checklist","we-owe","mn-title-registration","federal-tila","federal-credit-application","federal-adverse-action","federal-risk-pricing"]},
  {id:"lease",label:"Lease",ids:["lease-contract","privacy-notice","insurance-checklist","delivery-inspection","delivery-acceptance","mn-title-registration","federal-lease"]},
  {id:"inventory-audit",label:"Inventory Audit",ids:["physical-inventory","daily-lot-list","key-control","inventory-discrepancy","title-tracking"]},
  {id:"missing-title",label:"Missing Title",ids:["missing-title","title-tracking","mn-duplicate-title","mn-due-diligence","mn-statement-facts","mn-conditional-transfer"]},
  {id:"title-correction",label:"Title Correction",ids:["title-correction","mn-corrected-title","mn-ownership-correction","lien-release"]},
  {id:"salvage-rebuilt",label:"Salvage / Rebuilt",ids:["structural-inspection","title-brand-disclosure","prior-damage-disclosure","mn-reconstruction","mn-salvage-inspection","mn-title-registration"]},
  {id:"import-special",label:"Import & Special Titles",ids:["out-state-title","federal-hs7","federal-epa3520","federal-cbp7501","mn-title-registration"]},
  {id:"compliance-audit",label:"Compliance Audit",ids:["closing-checklist","document-index","archive-checklist","mn-record-request","mn-dealer-electronic-records","federal-8300"]},
  {id:"dealer-administration",label:"Dealership Administration",ids:["mn-dealer-license","mn-dealer-renewal","mn-dealer-location","mn-dealer-zoning","mn-dealer-bond","mn-dealer-property","mn-dealer-workers-comp","mn-demo-plates","mn-dealer-electronic-records"]},
  {id:"vehicle-archive",label:"Vehicle Archive",ids:["lifecycle-report","document-index","title-delivery","listing-removal","archive-checklist"]},
];



