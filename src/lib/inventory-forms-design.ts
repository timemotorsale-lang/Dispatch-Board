/** Purpose-specific layout registry for original TMS operational worksheets.
 *  Catalog keys are stable: existing draft fields and print manifests keep their meaning.
 *  This module describes presentation, not workflow authorization or legal certification.
 */
export type InventoryFieldKind = "short" | "narrative" | "checklist" | "money" | "date";
export interface InventoryFormDesignField {
  key: string;
  kind: InventoryFieldKind;
  /** Grid span: 1 = half page, 2 = full content width. */
  width: 1 | 2;
}
export interface InventoryFormDesignSection {
  title: string;
  fields: InventoryFormDesignField[];
}
export interface InventoryFormDesign {
  sections: InventoryFormDesignSection[];
  /** Optional handwritten record-keeper review lines. These do not authorize transitions. */
  acknowledgment?: string[];
}
type SectionSpec = readonly [title: string, fields: string];
const kinds: Record<string, InventoryFieldKind> = {
  s: "short", n: "narrative", c: "checklist", m: "money", d: "date",
};
/**
 * Each section explicitly lists original catalog input positions (1-based).
 * s = short text, n = narrative, c = recorded status/checklist response,
 * m = monetary amount, d = date/reference. Checklist responses remain free text,
 * never inferred checked, and monetary values are never calculated by this registry.
 */
function design(sections: readonly SectionSpec[], acknowledgment: string[] = ["Prepared by (initials / date)"]): InventoryFormDesign {
  return {
    sections: sections.map(([title, spec]) => ({
      title,
      fields: spec.trim().split(/\s+/).map(token => {
        const match = /^(\d+)([sncmd])([12])?$/.exec(token);
        if (!match) throw new Error(`Invalid form design token: ${token}`);
        const kind = kinds[match[2]];
        return {
          key: `field${match[1]}`,
          kind,
          width: match[3] ? Number(match[3]) as 1 | 2 : kind === "narrative" || kind === "checklist" ? 2 : 1,
        };
      }),
    })),
    acknowledgment,
  };
}
const reviewed = ["Prepared by (initials / date)", "Reviewed by (initials / date)"];
const recorded = ["Recorded by (initials / date)"];
const handoff = ["Released by (initials / date)", "Received by (initials / date)"];

export const INVENTORY_FORM_DESIGNS: Record<string, InventoryFormDesign> = {
  "consignment-acquisition-review": design([
    ["Parties and dates","1n 2n 3d 4d"],["Vehicle and odometer","5s 6s 7s 8s 9s 10n"],
    ["Terms and insurance","11n 12n 13s 14s 15s 16s"],["Signed agreement and owner copies / disposition follow-up","17n 18n 19n"]
  ],[]),
  "inventory-deal-jacket": design([
    ["Intake and acquisition reference", "1s 2s"], ["Custody and filing", "3s 4s"],
    ["Document completeness and next action", "5c 6n"],
  ], recorded),
  "auction-arbitration-evidence": design([
    ["Auction transaction and observation", "1s 2d"], ["Discrepancy and evidence", "3n 4n"],
    ["Contact and follow-up", "5s 6d 7n"],
  ], recorded),
  // Sourcing and appraisal
  "appraisal-summary": design([
    ["Appraisal record", "1s2"], ["Condition assessment", "2n 3n 4n"],
    ["Valuation and recommendation", "5m 6n 7n"],
  ], reviewed),
  "trade-appraisal": design([
    ["Trade inspection", "1s2 2n 3n"], ["Mileage and value", "4s 5m"],
    ["Recommendation", "6n"],
  ], reviewed),
  "auction-appraisal": design([
    ["Auction identification", "1s 2s"], ["Observed condition", "3n"],
    ["Bid considerations", "4m 5m 6n"],
  ], reviewed),
  "mechanical-appraisal": design([
    ["Inspector", "1s2"], ["Mechanical systems", "2n 3n 4n 5n"],
    ["Repair allowance", "6m2"],
  ], reviewed),
  "body-appraisal": design([
    ["Inspector", "1s2"], ["Body and exterior", "2n 3n 4n 5n"],
    ["Repair allowance", "6m2"],
  ], reviewed),
  "recon-cost-estimate": design([
    ["Estimate preparer", "1s2"], ["Estimated costs", "2m 3m 4m 5m 6m"],
    ["Estimated total", "7m2"],
  ], reviewed),
  "comparables": design([
    ["Research context", "1s 2s"], ["Comparable listings", "3n 4n 5n"],
    ["Value adjustments and conclusion", "6n 7n"],
  ], reviewed),
  "maximum-purchase": design([
    ["Retail target and margin", "1m 2m"], ["Estimated acquisition exposure", "3m 4m"],
    ["Bid ceiling and review", "5m 6s"],
  ], reviewed),
  "retail-valuation": design([
    ["Valuation basis", "1s2 2n"], ["Retail estimate and review", "3m 4s"],
  ], reviewed),
  "wholesale-valuation": design([
    ["Valuation basis", "1s2 2n"], ["Wholesale estimate and review", "3m 4s"],
  ], reviewed),
  "purchase-approval": design([
    ["Request under review", "1s 2m"], ["Budget and recorded decision", "3n 4n 5s2"],
  ], reviewed),
  "history-cover": design([
    ["Report identification", "1s 2d 3s2"], ["Recorded issues", "4n"],
    ["Review and attachment", "5s 6s"],
  ], reviewed),
  "auction-run-list": design([
    ["Auction run", "1s 2s"], ["Target vehicles and limits", "3n 4n"],
    ["Recorded outcome", "5n"],
  ], recorded),
  "acquisition-decision": design([
    ["Decision record", "1s 2s"], ["Acquisition rationale and risk", "3n 4n"],
    ["Recorded decision and follow-up", "5n 6n"],
  ], reviewed),
  // Acquisition and transport
  "seller-info": design([
    ["Seller and purchase references", "1s 2s 3s2"],
    ["Identity check and follow-up", "4c 5n"],
  ], recorded),
  "acquisition-cost-summary": design([
    ["Reconciliation preparer", "1s2"], ["Recorded acquisition costs", "2m 3m 4m 5m"],
    ["Reconciled total", "6m2"],
  ], reviewed),
  "transport-request": design([
    ["Transport request", "1s2"], ["Pickup and delivery", "2s 3s"],
    ["Carrier and schedule", "4s 5d"], ["Instructions", "6n"],
  ], recorded),
  "transport-receipt": design([
    ["Transport delivery", "1s 2d 3s2"], ["Receipt observations", "4c 5c"],
    ["Exceptions", "6n"],
  ], recorded),
  "transport-condition": design([
    ["Inspected by", "1s2"], ["Pickup and delivery condition", "2n 3n 4n"],
    ["Evidence and follow-up", "5s2 6n"],
  ], recorded),
  // Intake and custody
  "intake-summary": design([
    ["Arrival and receiving", "1s 2d 3s 4s"], ["Open intake issues", "5n"],
  ], recorded),
  "receiving-report": design([
    ["Receiving record", "1s 2d 3s2"], ["Condition and items received", "4n 5n"],
    ["Receiving exceptions", "6n"],
  ], recorded),
  "arrival-condition": design([
    ["Inspector", "1s2"], ["Arrival condition", "2n 3n 4n"],
    ["Damage and photo evidence", "5s 6s"], ["Next action", "7n"],
  ], recorded),
  "vin-verification": design([
    ["Observed identification", "1s2 2s 3s"], ["Discrepancies and follow-up", "4n 5n"],
  ], reviewed),
  "mileage-worksheet": design([
    ["Observed reading", "1s 2s"], ["Reading source and recorder", "3s 4s"],
    ["Discrepancies and follow-up", "5n 6n"],
  ], reviewed),
  "key-accessory-checklist": design([
    ["Keys and remotes", "1s 2s"], ["Accessories inventory", "3c1 4c1 5n"],
    ["Missing items", "6n"],
  ], recorded),
  "property-receipt": design([
    ["Custody record", "1s2 2n"], ["Storage and return arrangements", "3s2 4n 5n"],
  ], recorded),
  "custody-ack": design([
    ["Handoff participants", "1s 2s"], ["Handoff date and location", "3d 4s"],
    ["Items and exceptions", "5n 6n"],
  ], handoff),
  "missing-docs": design([
    ["Missing item and requester", "1s 2s"], ["Request and due dates", "3d 4d"],
    ["Follow-up and resolution", "5n 6n"],
  ], recorded),
  "stock-identification": design([
    ["Inventory identification", "1s 2c1 3s 4s"], ["Recorded check", "5s2"],
  ], recorded),
  // Title and ownership
  "title-receipt": design([
    ["Receipt details", "1s 2d"], ["Title and storage references", "3s 4s"],
    ["Missing items", "5n"],
  ], recorded),
  "missing-title": design([
    ["Title case", "1s 2s"], ["Request and due dates", "3d 4d"],
    ["Status and follow-up", "5s2 6n"],
  ], recorded),
  "title-tracking": design([
    ["Title reference and custody", "1s 2s"], ["Current status and due date", "3s 4d"],
    ["Next action", "5n"],
  ], recorded),
  "title-correction": design([
    ["Document reference", "1s2"], ["Correction details", "2n 3n"],
    ["Contact and status", "4s 5s"],
  ], recorded),
  "ownership-verification": design([
    ["Ownership source records", "1n 2s 3s"], ["Discrepancies and reviewer", "4n 5s2"],
  ], reviewed),
  "out-state-title": design([
    ["Origin and title reference", "1s 2s"], ["Lien and follow-up documentation", "3n 4n"],
    ["Assigned review", "5s2"],
  ], reviewed),
  // Inspection and reconditioning (not replacements for official TMS RO/QC workflows)
  "diagnosis": design([
    ["Diagnostic technician and symptom", "1s2 2n"], ["Findings and diagnostic code", "3n 4s2"],
    ["Recommended repair and next action", "5n 6n"],
  ], recorded),
  "mechanical-estimate": design([
    ["Technician and repair scope", "1s2 2n"], ["Estimated repair costs", "3m 4m 5m 6m"],
  ], reviewed),
  "body-estimate": design([
    ["Estimator and affected body panels", "1s2 2n"], ["Proposed repair", "3n"],
    ["Estimated repair costs", "4m 5m 6m2"],
  ], reviewed),
  "technician-worksheet": design([
    ["Technician and assigned work", "1s2 2n"], ["Work notes and measurements", "3n 4n"],
    ["Parts and open items", "5s2 6n"],
  ], recorded),
  "detailing-checklist": design([
    ["Detail assignment", "1s2"], ["Detailing observations", "2c1 3c1 4c1 5c1"],
    ["Unresolved items", "6n"],
  ], recorded),
  "road-test": design([
    ["Road test details", "1s 2s"], ["Recorded mileage", "3s 4s"],
    ["Road test observations", "5n 6n 7n"],
  ], recorded),
  "recall-review": design([
    ["Recall check", "1s 2d 3s2"], ["Open recall information", "4n"], ["Next action", "5n"],
  ], reviewed),
  "structural-inspection": design([
    ["Inspector", "1s2"], ["Structural findings", "2n 3n 4n"], ["Escalation", "5n"],
  ], reviewed),
  // Costs and valuation (amounts supplied by authorized staff; never auto-implied)
  "investment-summary": design([
    ["Prepared by", "1s2"], ["Recorded investment components", "2m 3m 4m"],
    ["Recorded total", "5m2"],
  ], reviewed),
  "detailed-cost-sheet": design([
    ["Vehicle acquisition costs", "1m 2m 3m"], ["Reconditioning and other costs", "4m 5m 6m 7m"],
    ["Recorded total", "8m2"],
  ], reviewed),
  "one-page-cost-sheet": design([
    ["Incurred costs", "1m 2m 3m 4m"], ["Separate estimated costs", "5m2"],
  ], reviewed),
  "acquisition-cost": design([
    ["Acquisition costs", "1m 2m 3m 4m"], ["Recorded total", "5m2"],
  ], reviewed),
  "recon-cost": design([
    ["Recon cost components", "1m 2m 3m 4m 5m"], ["Recorded total", "6m2"],
  ], reviewed),
  "cost-approval": design([
    ["Cost request", "1n 2n"], ["Budget review", "3n 4s2 5n"],
  ], reviewed),
  "carrying-cost": design([
    ["Holding period and cost", "1s 2m 3m 4m 5m"], ["Recorded total", "6m2"],
  ], reviewed),
  "retail-pricing": design([
    ["Proposed price and market basis", "1m2 2n"], ["Target gross and recorded review", "3m 4s 5n"],
  ], reviewed),
  "price-adjustment": design([
    ["Price comparison", "1m 2m"], ["Adjustment rationale and recorded review", "3n 4s2 5n"],
  ], reviewed),
  "market-comparables": design([
    ["Research basis", "1s2"], ["Comparable vehicles", "2n 3n 4n"],
    ["Adjustments and suggested price", "5n 6m2"],
  ], reviewed),
  "expected-gross": design([
    ["Expected proceeds and estimated investment", "1m 2m"], ["Projected gross and assumptions", "3m2 4n"],
  ], reviewed),
  "actual-gross": design([
    ["Recorded proceeds and investment", "1m 2m"], ["Recorded gross and reconciliation", "3m 4s"],
  ], reviewed),
  "write-down": design([
    ["Current investment and proposal", "1m 2m"], ["Reason and recorded review", "3n 4s2 5n"],
  ], reviewed),
  // Marketing readiness and inventory control
  "photo-checklist": design([
    ["Photo review", "1s 2s"], ["Coverage checklist", "3c1 4c1 5c"], ["Retakes", "6n"],
  ], recorded),
  "marketing-readiness": design([
    ["Reviewer", "1s2"], ["Listing preparation checklist", "2c1 3c1 4c1 5c1"], ["Open issues", "6n"],
  ], reviewed),
  "physical-inventory": design([
    ["Verification details", "1s 2d"], ["Observed stock and custody", "3s 4s 5c"],
    ["Discrepancies", "6n"],
  ], recorded),
  "daily-lot-list": design([
    ["Lot check", "1s 2d 3s2"], ["Vehicle presence and condition", "4c 5n"],
    ["Follow-up", "6n"],
  ], recorded),
  "aging-action-plan": design([
    ["Review date and holding period", "1d 2s"], ["Aging assessment and action", "3n 4n"],
    ["Assigned follow-up", "5s 6d"],
  ], reviewed),
  "department-handoff": design([
    ["Department transfer", "1s 2s"], ["Handoff participants", "3s 4s"], ["Open items", "5n"],
  ], handoff),
  "movement-log": design([
    ["Movement record", "1s 2d"], ["From and to locations", "3s 4s"],
    ["Reason and key custody", "5n 6s2"],
  ], recorded),
  "key-control": design([
    ["Key reference and release", "1s 2s"], ["Receiving and timing", "3s 4d"],
    ["Return reference", "5s2"],
  ], handoff),
  "inventory-discrepancy": design([
    ["Observed discrepancy", "1s2 2n"], ["Expected record and evidence", "3n 4s2"],
    ["Corrective action", "5n"],
  ], reviewed),
  "hold-release-review": design([
    ["Recorded hold and restrictions", "1n 2n"], ["Evidence and review", "3n 4s2"],
    ["Next action", "5n"],
  ], reviewed),
  // Delivery preparation
  "delivery-inspection": design([
    ["Delivery inspector and date", "1s 2d"], ["Delivery condition", "3c1 4c1 5n"],
    ["Items to resolve", "6n"],
  ], recorded),
  "insurance-checklist": design([
    ["Verification record", "1s 2s 3d2"], ["Outstanding items", "4n"],
  ], reviewed),
  "closing-checklist": design([
    ["Preparation record", "1s 2s"], ["Closing preparation checks", "3c 4c"],
    ["Outstanding conditions", "5n"],
  ], reviewed),
  // Disposition and archive
  "disposition-summary": design([
    ["Disposition record", "1s 2s 3s 4d"], ["Open items and next action", "5n 6n"],
  ], recorded),
  "listing-removal": design([
    ["Reviewer", "1s2"], ["Channel removal checklist", "2c1 3c1 4c"],
    ["Verified removal date and outstanding channels", "5d2 6n"],
  ], recorded),
  "lifecycle-report": design([
    ["Preparation and acquisition reference", "1s 2s"], ["Recon and release", "3n 4d2"],
    ["Disposition and outstanding issues", "5s2 6n"],
  ], reviewed),
  "document-index": design([
    ["Index preparer", "1s2"], ["Document references by stage", "2n 3n 4n 5n"],
    ["Missing documents", "6n"],
  ], recorded),
  "title-delivery": design([
    ["Recipient and method", "1s 2s"], ["Sending and confirmation", "3d 4s"],
    ["Outstanding action", "5n"],
  ], recorded),
  "exception-report": design([
    ["Report details", "1s2 2n"], ["Reference and responsibility", "3s 4s 5d2"],
    ["Recorded resolution", "6n"],
  ], recorded),
  "return-intake": design([
    ["Return receipt", "1s 2d 3s2"], ["Condition and custody", "4n 5n"],
    ["Next action", "6n"],
  ], recorded),
  "reactivation-review": design([
    ["Review and reason", "1s2 2n"], ["Title and condition review", "3n 4n"],
    ["Open issues and next action", "5n 6n"],
  ], reviewed),
  "archive-checklist": design([
    ["Archive preparer", "1s2"], ["Archive completeness checklist", "2c 3c 4n"],
    ["Archive reference", "5s2"],
  ], recorded),
};
