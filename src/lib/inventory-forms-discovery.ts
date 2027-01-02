import { INVENTORY_FORMS, inventoryFormSourceGroup, type InventoryForm, type InventoryFormPack } from "./inventory-forms-catalog";

export const LIFECYCLE_GROUPS = [
  "Acquisition & Appraisal", "Intake & Transportation", "Title & Compliance",
  "Recon & Inspection", "Lot & Merchandising", "Sale & Delivery",
  "Wholesale & Disposition", "Management & Administration",
] as const;
type Group = typeof LIFECYCLE_GROUPS[number];
const categoryGroups: Record<string, Group> = {
  "Sourcing & appraisal": LIFECYCLE_GROUPS[0], "Acquisition & purchase": LIFECYCLE_GROUPS[0],
  "Intake & custody": LIFECYCLE_GROUPS[1], "Title & ownership": LIFECYCLE_GROUPS[2],
  "Tax & compliance": LIFECYCLE_GROUPS[2], "Import & special titles": LIFECYCLE_GROUPS[2],
  "Inspection & recon": LIFECYCLE_GROUPS[3], "Marketing & frontline": LIFECYCLE_GROUPS[4],
  "Reservations & test drives": LIFECYCLE_GROUPS[5], "Sale & delivery": LIFECYCLE_GROUPS[5],
  "Finance & leasing": LIFECYCLE_GROUPS[5], "Wholesale & disposition": LIFECYCLE_GROUPS[6],
  "Post-sale & archive": LIFECYCLE_GROUPS[6], "Cost & valuation": LIFECYCLE_GROUPS[7],
  "Inventory control": LIFECYCLE_GROUPS[7], "Dealership administration": LIFECYCLE_GROUPS[7],
};
export function isResource(form: InventoryForm) {
  return form.category === "Industry resources";
}
export function lifecycleGroup(form: InventoryForm): Group | "Resources" {
  if (isResource(form)) return "Resources";
  if (["transport-request","transport-receipt","transport-condition","location-transfer","transfer-authorization"].includes(form.id)) return LIFECYCLE_GROUPS[1];
  if (["key-tag","windshield-tag","lot-tag","key-control","daily-lot-list","lot-hold-tag"].includes(form.id)) return LIFECYCLE_GROUPS[4];
  return categoryGroups[form.category] ?? LIFECYCLE_GROUPS[7];
}
const defaults = ["intake-summary","receiving-report","inventory-bill-sale","appraisal-summary","trade-appraisal","mileage-worksheet","vin-verification","key-accessory-checklist","acquisition-cost-summary","mn-title-registration","lien-release","title-tracking","vehicle-inspection","final-qc","window-standard","key-tag","buyers-guide","test-drive-departure","delivery-inspection","closing-checklist"];
const roleSuggestions: {roles: string[]; ids: string[]}[] = [
  {roles:["Inventory Manager","Service Department Manager","Vehicle Operations Lead","Service Advisor"],ids:["inventory-deal-jacket","road-test","diagnosis","detailing-checklist","recon-work-order","frontline-release","lot-hold-tag"]},
  {roles:["Office Manager","Front Desk Operations Coordinator","Office / Front Desk Manager","Operations Coordinator"],ids:["title-receipt","missing-title","mn-duplicate-title","title-correction","missing-docs"]},
  {roles:["Salesperson","Marketing/Advertisement Manager","Marketing & Advertisement Manager"],ids:["photo-checklist","marketing-readiness","feature-sheet","mirror-hanger","reserved-tag","sold-tag"]},
  {roles:["Mechanic"],ids:["technician-worksheet","diagnosis","structural-inspection","repair-work-order"]},
  {roles:["General Manager"],ids:["physical-inventory","aging-action-plan","disposition-summary","document-index","auction-arbitration-evidence"]},
];
const index = new Map(INVENTORY_FORMS.map(f=>[f.id,f]));
export function validFavoriteIds(ids: unknown): string[] {
  return Array.isArray(ids) ? [...new Set(ids.filter((id): id is string => typeof id==="string" && !!index.get(id) && !isResource(index.get(id)!)))].slice(0,100) : [];
}
export function dailyForms(roles: readonly string[], favorites: string[], historical = false): InventoryForm[] {
  const suggestions = roleSuggestions.filter(group=>group.roles.some(role=>roles.includes(role))).flatMap(group=>group.ids);
  const prior = historical ? ["lifecycle-report","document-index","title-delivery","archive-checklist","exception-report","reactivation-review","return-intake"] : [];
  return [...new Set([...validFavoriteIds(favorites).slice(0,8),...prior,...defaults.slice(0,4),...suggestions,...defaults])].flatMap(id=>index.get(id) ?? []).slice(0,25);
}
export function searchInventoryForms(search:string, category:string, language:string, source:string, lifecycle = "") {
  const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return INVENTORY_FORMS.filter(form=>
    (!category || form.category===category) && (!language || form.language===language) &&
    (!source || inventoryFormSourceGroup(form)===source) && (!lifecycle || lifecycleGroup(form)===lifecycle) &&
    terms.every(term=>{const haystack=[form.id,form.label,form.category,lifecycleGroup(form),form.sourceFormId,form.sourceAgency,inventoryFormSourceGroup(form),...form.aliases].join(" ").toLowerCase(); return term.length<=3 ? haystack.split(/[^a-z0-9]+/).some(word=>word.startsWith(term)) : haystack.includes(term);})
  );
}
const packGroups: Record<string,Group> = {
  "acquisition-intake":LIFECYCLE_GROUPS[1], appraisal:LIFECYCLE_GROUPS[0], "trade-in":LIFECYCLE_GROUPS[0],
  recon:LIFECYCLE_GROUPS[3], "outside-vendor":LIFECYCLE_GROUPS[3], "frontline-release":LIFECYCLE_GROUPS[4],
  "active-inventory":LIFECYCLE_GROUPS[4], "title-ownership":LIFECYCLE_GROUPS[2], reservation:LIFECYCLE_GROUPS[5],
  "test-drive":LIFECYCLE_GROUPS[5], wholesale:LIFECYCLE_GROUPS[6], "retail-cash":LIFECYCLE_GROUPS[5],
  "outside-finance":LIFECYCLE_GROUPS[5], bhph:LIFECYCLE_GROUPS[5], lease:LIFECYCLE_GROUPS[5],
  "inventory-audit":LIFECYCLE_GROUPS[7], "missing-title":LIFECYCLE_GROUPS[2], "title-correction":LIFECYCLE_GROUPS[2],
  "salvage-rebuilt":LIFECYCLE_GROUPS[2], "import-special":LIFECYCLE_GROUPS[2], "compliance-audit":LIFECYCLE_GROUPS[7],
  "dealer-administration":LIFECYCLE_GROUPS[7], "vehicle-archive":LIFECYCLE_GROUPS[6],
};
export const COMMON_PACK_IDS = ["acquisition-intake","appraisal","trade-in","recon","frontline-release","active-inventory","title-ownership","test-drive","wholesale","retail-cash"];
export function packGroup(pack:InventoryFormPack) {return packGroups[pack.id] ?? "Custom packs";}
export function groupPacks<T extends InventoryFormPack>(packs:T[]) {
  return ["Frequently used packs",...LIFECYCLE_GROUPS,"Custom packs"].map(label=>({
    label, packs:label==="Frequently used packs" ? COMMON_PACK_IDS.flatMap(id=>packs.find(p=>p.id===id) ?? []) : packs.filter(p=>!COMMON_PACK_IDS.includes(p.id) && packGroup(p)===label)
  })).filter(group=>group.packs.length);
}
export const ISSUER_DIRECTORIES = [
  {label:"Minnesota DVS",url:"https://drive.mn.gov/",purpose:"Title, registration and dealer forms"},
  {label:"Minnesota Department of Revenue",url:"https://www.revenue.state.mn.us/",purpose:"Minnesota tax forms"},
  {label:"FTC",url:"https://www.ftc.gov/business-guidance/industry/automobiles",purpose:"Used vehicle disclosure guidance"},
  {label:"IRS",url:"https://www.irs.gov/forms-pubs",purpose:"Federal tax forms"},
  {label:"NHTSA",url:"https://www.nhtsa.gov/importing-vehicle",purpose:"Vehicle import and safety resources"},
  {label:"CFPB",url:"https://www.consumerfinance.gov/compliance/",purpose:"Consumer finance compliance resources"},
  {label:"EPA",url:"https://www.epa.gov/importing-vehicles-and-engines",purpose:"Vehicle emissions import guidance"},
  {label:"CBP",url:"https://www.cbp.gov/trade",purpose:"Customs entry guidance"},
];
export function issuerFallback(form:InventoryForm) {
  if (["mn-demo-plates","mn-dealer-new-checklist","mn-dealer-workers-comp"].includes(form.id)) return {label:"Minnesota DVS dealer guide",url:"https://assets.dps.mn.gov/files/dvs/dvs-motor-vehicle-dealer-guide.pdf?v=1765415420"};
  if (inventoryFormSourceGroup(form)==="Minnesota") return ISSUER_DIRECTORIES.find(x=>x.label===(form.sourceAgency==="Minnesota Department of Revenue"?"Minnesota Department of Revenue":"Minnesota DVS"));
  if (form.id==="federal-8300") return {label:"IRS Form 8300",url:"https://www.irs.gov/forms-pubs/about-form-8300"};
  if (form.id.startsWith("buyers-guide")) return ISSUER_DIRECTORIES.find(x=>x.label==="FTC");
  return ISSUER_DIRECTORIES.find(x=>form.sourceAgency?.startsWith(x.label));
}
