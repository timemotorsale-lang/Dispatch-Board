/** Source-specific intake facts, not an executed legal document. */
export type AcquisitionSourceKind = "AUCTION" | "TRADE" | "DIRECT_PURCHASE" | "DEALER_TRANSFER" | "CONSIGNMENT" | "OTHER";
export type SourceField = { key: string; label: string; multiline?: boolean; date?: boolean; required?: boolean };
export type AcquisitionSourceDetails = { source: AcquisitionSourceKind; fields: Record<string, string> };
const f = (key: string, label: string, options: Omit<SourceField, "key"|"label"> = {}): SourceField => ({key,label,...options});
const identity = [f("bodyStyle","Body style",{required:true}),f("plate","Plate number (or no plate)",{required:true}),f("registrationState","Registration state",{required:true}),f("titleNumber","Title number"),f("titleState","Title state")];
const proof = [f("agreementReference","Signed agreement / document reference"),f("odometerReference","Odometer disclosure reference"),f("titleReference","Assigned title / receipt reference"),f("damageReference","Damage disclosure / supporting records")];
export const SOURCE_FORMS: Record<AcquisitionSourceKind,{ title:string; formId?:string; fields:SourceField[] }> = {
 DIRECT_PURCHASE:{title:"Inventory bill of sale",formId:"inventory-bill-sale",fields:[f("sellerAddress","Seller street address, city, state, ZIP"),f("sellerPhone","Seller phone"),f("sellerDealerNumber","Seller dealer number (if applicable)"),f("seller2","Additional seller / owner"),f("seller2Address","Additional seller address"),f("allSellersAddendum","Other sellers / signed addendum reference",{multiline:true}),...identity.map(field=>({...field,required:false})),f("paymentMethod","Payment method"),f("paymentTerms","Payment terms / status"),f("lienholder","Lienholder / payoff details"),...proof]},
 CONSIGNMENT:{title:"Consignment agreement",formId:"consignment-acquisition-review",fields:[f("owners","Every owner's full name, address and phone (one owner per line)",{multiline:true,required:true}),f("dealers","All dealers: name, address, phone and license number",{multiline:true,required:true}),f("startsOn","Agreement begins",{date:true,required:true}),f("endsOn","Agreement ends",{date:true,required:true}),...identity,f("odometerAtSigning","Odometer at signing (reading + unit or applicable reporting reference)",{required:true}),f("saleTerms","Permitted sale price and terms",{multiline:true,required:true}),f("compensation","Dealer compensation calculation",{multiline:true,required:true}),f("insuranceParty","Party responsible for insurance",{required:true}),f("insurer","Insurance company",{required:true}),f("policyNumber","Insurance policy number",{required:true}),f("titleCustodian","Title held by"),f("agreementReference","Signed agreement reference (all owners and dealer)",{required:true}),f("copiesProvided","Owner copies provided / reference",{required:true}),f("returnInstructions","Return arrangements / follow-up",{multiline:true})]},
 AUCTION:{title:"Auction acquisition",fields:[f("auctionName","Auction / selling organization"),f("auctionLocation","Auction location"),f("lotRun","Lot / run number"),f("invoice","Auction invoice / transaction ID"),f("sellerDealerNumber","Seller dealer number"),f("fees","Auction fees / reference"),f("conditionReport","Condition report / arbitration deadline"),...proof]},
 TRADE:{title:"Trade-in acquisition",fields:[f("dealReference","Related deal / trade agreement"),f("sellerAddress","Trade owner address"),f("seller2","Additional trade owner"),f("seller2Address","Additional owner address"),f("tradeAllowance","Trade allowance / agreement reference"),f("lienholder","Lienholder"),f("payoffReference","Payoff amount / authorization reference"),...identity.map(field=>({...field,required:false})),...proof]},
 DEALER_TRANSFER:{title:"Dealer transfer / wholesale acquisition",fields:[f("fromDealer","Source dealer or location"),f("sellerAddress","Source dealer address"),f("sellerDealerNumber","Source dealer license number"),f("transferReference","Transfer / wholesale invoice reference"),f("transportReference","Custody and transport reference"),...identity.map(field=>({...field,required:false})),...proof]},
 OTHER:{title:"Other acquisition",fields:[f("explain","Acquisition method / reason",{multiline:true}),f("authority","Ownership or authority basis"),f("sellerAddress","Source address"),...proof]},
};
export function sourceForm(source:string) { return Object.prototype.hasOwnProperty.call(SOURCE_FORMS,source) ? SOURCE_FORMS[source as AcquisitionSourceKind] : undefined; }
export function normalizeSourceDetails(value:unknown, source:string): AcquisitionSourceDetails | undefined {
 if(value == null) return;
 if(!value || typeof value!=="object" || Array.isArray(value)) throw Error("Invalid acquisition source details.");
 const raw=value as Record<string,unknown>, definition=sourceForm(source);
 if(!definition || raw.source!==source || !raw.fields || typeof raw.fields!=="object" || Array.isArray(raw.fields)) throw Error("Acquisition details must match the selected source.");
 const fields:Record<string,string>={};
 for(const [key,val] of Object.entries(raw.fields)) {
  if(!definition.fields.some(field=>field.key===key) || typeof val!=="string" || val.length>1000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(val)) throw Error("Invalid acquisition field: "+key);
  fields[key]=val.trim();
 }
 for(const field of definition.fields.filter(item=>item.date)) {const value=fields[field.key];if(value && (!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)) throw Error("Invalid "+field.label+".");}
 if(fields.startsOn && fields.endsOn && fields.endsOn<fields.startsOn) throw Error("Consignment end date must follow its start date.");
 return {source:source as AcquisitionSourceKind,fields};
}
export function consignmentIssue(source:string, data:AcquisitionSourceDetails|undefined, purchaseCents:number|null, acquiredOn:string, currentDate=acquiredOn) {
 if(source!=="CONSIGNMENT") return null;
 if(purchaseCents!==null) return "Consignment is not a purchase. Clear purchase amount; record compensation in the agreement.";
 const fields=data?.source===source?data.fields:{};
 const missing=SOURCE_FORMS.CONSIGNMENT.fields.find(f=>f.required&&!fields[f.key]?.trim());
 if(missing) return "Consignment: enter "+missing.label+".";
 if(fields.endsOn<currentDate) return "Consignment has expired. Renew or return the vehicle before opening inventory.";
 if(fields.startsOn>acquiredOn || fields.endsOn<acquiredOn) return "Consignment agreement must cover the acquisition date.";
 return null;
}
export function sourceDraftInputs(details:{source:string;sourceDetails?:AcquisitionSourceDetails;seller:string;acquiredOn:string;purchaseCents:number|null;reference:string;odometer:number|null;odometerUnit:string;whereabouts:string}): Record<string,Record<string,string>> {
 const v=details.sourceDetails?.source===details.source?details.sourceDetails.fields:{};
 if(details.source==="DIRECT_PURCHASE") return {"inventory-bill-sale":{acq_date:details.acquiredOn,purchase_price:details.purchaseCents===null?"":(details.purchaseCents/100).toFixed(2),payment_method:v.paymentMethod||"",payment_reference:details.reference,payment_status:v.paymentTerms||"",delivery:details.whereabouts,seller_1:details.seller,seller_1_address:v.sellerAddress||"",seller_dealer_number:v.sellerDealerNumber||"",seller_2:v.seller2||"",seller_2_address:v.seller2Address||"",body_style:v.bodyStyle||"",plate:v.plate||"",reg_state:v.registrationState||"",title_no:v.titleNumber||"",title_state:v.titleState||"",odometer:details.odometer===null?"":details.odometer+" "+details.odometerUnit,lienholder:v.lienholder||""}};
 if(details.source==="CONSIGNMENT") return {"consignment-acquisition-review":Object.fromEntries(SOURCE_FORMS.CONSIGNMENT.fields.map((field,i)=>["field"+(i+1),v[field.key]||""]))};
 return {};
}
