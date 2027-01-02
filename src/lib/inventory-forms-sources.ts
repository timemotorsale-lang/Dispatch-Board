/** Source register: public blank originals and references only; no vehicle data is sent.
 * URLs reviewed against issuer publications on 2027-01-01. A source link is not an issued document.
 */
export type InventoryExternalKind = "official-pdf" | "official-guidance" | "official-portal" | "secure-original" | "licensed-catalog" | "industry-reference";
export type InventorySourceGroup = "Minnesota" | "Federal" | "Industry" | "TMS" | "Existing workflow" | "Controlled";
export interface InventoryExternalSource {
  id: string; label?: string; category?: string; group: "Minnesota" | "Federal" | "Industry";
  agency: string; kind: InventoryExternalKind; url: string; formId: string; revision?: string;
  notes: string; aliases?: string[]; language?: string; public?: boolean;
}
const d = "https://assets.dps.mn.gov/files/dvs/";
const titleGuide = d + "dvs-minnesota-titles-booklet.pdf?v=1780925153";
const dealerGuide = d + "dvs-motor-vehicle-dealer-guide.pdf?v=1765415420";
const mn = (id:string, label:string|undefined, formId:string, kind:InventoryExternalKind,url:string,notes:string,category="Title & ownership",revision?:string):InventoryExternalSource => ({id,label,formId,kind,url,notes,category,revision,group:"Minnesota",agency:"Minnesota DVS"});
const fed = (id:string,label:string|undefined,formId:string,agency:string,kind:InventoryExternalKind,url:string,notes:string,category="Tax & compliance",revision?:string):InventoryExternalSource => ({id,label,formId,agency,kind,url,notes,category,revision,group:"Federal"});
const admin = "Dealership administration";
const docs = "https://drive.mn.gov/";
const finance = "Finance & leasing";
const importCategory = "Import & special titles";
export const INVENTORY_EXTERNAL_SOURCES: readonly InventoryExternalSource[] = [
  mn("mn-title-registration",undefined,"PS2000A","official-pdf",d+"dvs-ps2000a-application-to-title-register-a-vehicle.pdf?v=1797625412","Use the original two-page title application and its instructions.","Title & ownership","12/2026"),
  mn("mn-duplicate-title","Duplicate title, registration, cab or lien card","PS2067A","official-pdf",d+"dvs-ps2067a-application-duplicate-title-registration-cab-lien.pdf?v=1794597864","Use the issuing agency original; owner or authorized agent must complete applicable sections.","Title & ownership","11/2026"),
  mn("mn-duplicate-plates","Duplicate plates or stickers","PS2067B","official-pdf",d+"mv-ps2067b-duplicate-plate-stickers-application.pdf?v=1789413298","For replacement plates or stickers; not a duplicate title.","Title & ownership","07/2026"),
  mn("lien-release",undefined,"PS2017","official-pdf",d+"dvs-ps2017-secured-interest-change-from.pdf","Official PS2017-14, verified two-page PDF. If the issuer changes the link, search PS2017 at drive.mn.gov. Confirm the applicable lienholder release requirements.","Title & ownership","05/2026"),
  mn("mn-corrected-title","Corrected title or odometer application","PS2025A","official-pdf",d+"mv-ps2025a-application-corrected-title-odometer.pdf?v=1786549616","Corrected title/odometer; use the applicable original and required signatures.","Title & ownership","08/2026"),
  mn("mn-ownership-correction","Affidavit to correct ownership record","PS2025B","official-pdf",d+"dvs-ps2025-B-vehicle-ownership-correction-form.pdf?v=1789047658","Use official affidavit and required transfer documents.","Title & ownership","08/2026"),
  mn("mn-due-diligence","Affidavit regarding due diligence","PS2026","official-pdf",d+"mv-ps2026-due-diligence-affidavit.pdf?v=1789072620","For eligible missing-title cases; read age, ownership and evidence requirements.","Title & ownership","09/2026"),
  mn("mn-reconstruction","Declaration of reconstruction / special assembly","PS2015A","official-pdf",d+"dvs-ps2015A-declaration-reconstruction.pdf?v=1796420764","Declaration of reconstruction / special assembly; includes applicable instructions. Also known as PS2015.",importCategory,"11/2026"),
  mn("mn-sales-tax-affidavit","Motor vehicle sales tax affidavit","PS2080A","official-pdf",d+"dvs-ps2080a-sales-tax-affidavit.pdf","For applicable below-fair-market-value purchases; verify eligibility.","Tax & compliance","10/2026"),
  mn("mn-transfer-on-death","Transfer-on-death beneficiary application","PS2004","official-pdf",d+"dvs-ps2004-transfer-on-death.pdf","Special ownership situation; owner completes required designation and notarization.","Title & ownership","10/2026"),
  mn("mn-record-request","DVS vehicle records request","PS2502A","official-pdf",d+"dvs-ps2502a-dvs-record-request-form.pdf","Use only for authorized permissible requests; no staff or customer data is sent by the catalog link.","Title & ownership","7/2026"),
  mn("mn-demo-plates","Demonstration and in-transit plate application","PS2405","official-pdf",d+"dvs-dealer-demo-intransit-plate-application.pdf","Dealership plate application; authorized dealership signatory. If the PDF is unavailable, find PS2405 via Minnesota DVS.",admin,"7/2025"),
  mn("mn-statement-facts","Statement of facts — missing ownership evidence","PS2002","official-pdf",d+"dvs-ps2002-statement-of-facts.pdf?v=1791320585","Follow the issuer evidence instructions.","Title & ownership","10/2026"),
  mn("dealer-reassignment",undefined,"SRF","secure-original",dealerGuide,"Obtain authorized secure dealer reassignment originals through MADA or Northland NIADA. Never print a substitute."),
  mn("power-attorney",undefined,"SPOA","secure-original",titleGuide,"Secure power of attorney is conditional; obtain the authorized original. Ordinary powers of attorney are not interchangeable."),
  mn("title-brand-disclosure",undefined,"Title branding","official-guidance",titleGuide,"Use the appropriate title disclosure and ownership documents; do not substitute a TMS worksheet."),
  mn("prior-damage-disclosure",undefined,"Damage disclosure","official-guidance",titleGuide,"Use applicable official title disclosures."),
  mn("temporary-registration",undefined,"Dealer permits","official-portal","https://onlineservices.dps.mn.gov/EServices/Business/_/","Issue eligible permits through authorized DVS business services, not a generated PDF.","Sale & delivery"),
  mn("mn-conditional-transfer","Dealer conditional transfer instructions","Conditional transfer","official-guidance",titleGuide,"Review the DVS conditional transfer procedure and required supporting documents."),
  mn("mn-repossession","Repossession affidavit and title application","PS2024","official-pdf",d+"dvs-ps2024-repossession-affidavit-title-application.pdf?v=1790715251","Restricted repossession/title process; review authority and supporting documents."),
  mn("mn-dealer-license","Dealer license application","Dealer license","official-pdf",d+"DealerLicenseApplication.pdf","Confirm current license application with dealer licensing.",admin),
  mn("mn-dealer-renewal","Dealer license renewal","Dealer renewal","official-portal","https://onlineservices.dps.mn.gov/EServices/Business/_/","Renew through the authorized DVS business service.",admin),
  mn("mn-dealer-location","Commercial location checklist","PS2410","official-pdf",d+"DealerCommercialChecklist.pdf?v=1763160310","Dealer location inspection checklist.",admin),
  mn("mn-dealer-zoning","Dealer zoning verification","PS2421","official-pdf",d+"DealerZoningVerificationForm.pdf","For the relevant zoning authority to complete.",admin),
  mn("mn-dealer-bond","Dealer surety bond","PS2446","official-pdf",d+"DealerSuretyBond.pdf","Obtain the authorized surety documentation; verify current requirements.",admin),
  mn("mn-dealer-property","Dealer property lease verification","PS2407","official-pdf",d+"DealerPropertyLeaseVerificationForm.pdf","For verified dealership premises information.",admin),
  mn("mn-dealer-workers-comp","Workers compensation certification","PS2420","official-pdf","https://s3.us-east-2.amazonaws.com/assets.dps.mn.gov/s3fs-public/migrated-files/divisions/dvs/forms-documents/Documents/DealerCertificateofCompliance_WorkersCompensation.pdf","Issuer-hosted original; confirm current edition with dealer licensing.",admin,"05/2017"),
  mn("mn-dealer-central-records","Request centralized dealership records","Centralized records","official-pdf","https://s3.us-east-2.amazonaws.com/assets.dps.mn.gov/s3fs-public/dvs-dealer-centralized-records-form-2024-12.pdf","Agency-hosted application for new motor vehicle licensees; DVS guide and PDF footer differ on form ID. Verify applicability.",admin),
  mn("mn-dealer-electronic-records","Request electronic dealership records","Electronic records","official-pdf",d+"dvs-dealer-electronic-records-form-2024-12.pdf","Approval for eligible electronic records; guide and PDF footer differ on form ID. Do not discard required originals.",admin),
  mn("mn-dealer-ownership-change","Dealer ownership change","Ownership change","official-pdf",d+"DealerLicenseOwnershipChangeAdd.pdf","Use with applicable dealer licensing documentation.",admin),
  mn("mn-dealer-background","Dealer background check consent","Background check","official-pdf",d+"dvs-dealer-background-check-consent.pdf","Restricted personal information; submit through authorized process.",admin),
  mn("mn-dealer-new-checklist","New dealer license checklist","New dealer checklist","official-pdf",d+"checklist-new-dealer.pdf?v=1765415274","Dealer licensing reference checklist.",admin),
  mn("mn-dealer-closeout","Dealer close-out statement","Dealer close-out","official-pdf",d+"dvs-dealer-closeout-form-2025-1_0.pdf","For closing the dealership only.",admin),
  mn("mn-salvage-inspection","Salvage and reconstructed vehicle inspection","Vehicle inspection","official-portal",docs,"Find current inspection appointment and supporting document requirements.",importCategory),
  { ...mn("mn-st3","Minnesota certificate of exemption","ST3","official-pdf","https://www.revenue.state.mn.us/sites/default/files/2026-06/st3-26.pdf","Only for applicable sales/use tax exemptions; not blanket vehicle sales tax exemption.","Tax & compliance","2026"),agency:"Minnesota Department of Revenue" },
  ...([
    ["buyers-guide","FTC-455","English","https://www.ftc.gov/system/files/documents/plain-language/cfr_buyers_guides_english.pdf","For AS-IS when legally applicable, use pages 1 and 3 only. Verify Minnesota warranty eligibility; do not print both alternative fronts."],
    ["buyers-guide-implied","FTC-455","English","https://www.ftc.gov/system/files/documents/plain-language/cfr_buyers_guides_english.pdf","For implied warranty, use pages 2 and 3 only. Verify applicability; do not print both alternative fronts."],
    ["buyers-guide-es","FTC-455","Spanish","https://www.ftc.gov/system/files/documents/plain-language/cfr_buyers_guides_spanish_form.pdf","Spanish AS-IS original: use pages 1 and 3 only if legally applicable. Do not print both alternative fronts."],
    ["buyers-guide-implied-es","FTC-455","Spanish","https://www.ftc.gov/system/files/documents/plain-language/cfr_buyers_guides_spanish_form.pdf","Spanish implied warranty original: use pages 2 and 3 only. Verify applicability; do not print both alternative fronts."],
  ].map(([id,formId,language,url,notes])=>({...fed(id,undefined,formId,"FTC","official-pdf",url,notes,"Marketing & frontline","11/2016"),language,public:true}))),
  fed("odometer-disclosure",undefined,"49 CFR 580","NHTSA","official-guidance","https://www.nhtsa.gov/vehicle-safety/odometer-fraud","Use the required title or authorized disclosure; no universal substitute PDF.","Title & ownership"),
  fed("federal-8300","Report of qualifying cash payments","8300","IRS / FinCEN","official-pdf","https://www.irs.gov/pub/irs-pdf/f8300.pdf","Use only for applicable reportable transactions. Check filing method, timing and instructions with authorized staff.","Tax & compliance","12/2023"),
  fed("federal-w9","Request for taxpayer identification and certification","W-9","IRS","official-guidance","https://www.irs.gov/forms-pubs/about-form-w-9","Open the current IRS form and instructions. Restricted taxpayer data."),
  fed("privacy-notice",undefined,"Regulation P","CFPB / FTC","official-guidance","https://www.consumerfinance.gov/compliance/compliance-resources/other-applicable-requirements/privacy-notices/model-privacy-form/","Select and approve the appropriate privacy model; do not issue an unconfigured model.",finance),
  fed("federal-credit-application","Model credit application","Reg B Appendix B","CFPB","official-guidance","https://www.consumerfinance.gov/compliance/compliance-resources/other-applicable-requirements/equal-credit-opportunity-act/model-credit-application-and-sample-notification-forms/","Select relevant model and obtain approval before use.",finance),
  fed("federal-adverse-action","Sample credit decision notices","Reg B Appendix C","CFPB","official-guidance","https://www.consumerfinance.gov/rules-policy/regulations/1002/c/","Use the applicable approved notice and actual decision reasons.",finance),
  fed("federal-risk-pricing","Risk-based pricing and credit score notices","Reg V Appendix H","CFPB","official-guidance","https://www.consumerfinance.gov/rules-policy/regulations/1022/h/","Select and review the applicable model; no automatic credit decision.",finance),
  fed("federal-tila","Closed-end credit model disclosures","Reg Z Appendix H","CFPB","official-guidance","https://www.consumerfinance.gov/rules-policy/regulations/1026/h/","Model disclosures only; existing approved finance contracts remain authoritative.",finance),
  fed("federal-lease","Consumer lease model disclosures","Reg M Appendix A","CFPB","official-guidance","https://www.consumerfinance.gov/rules-policy/regulations/1013/2026-01-01/a/","Select applicable lease model; preserve existing lease workflow.",finance),
  fed("federal-hs7","Vehicle import declaration","HS-7","NHTSA","official-guidance","https://www.nhtsa.gov/importing-vehicle","Open the current HS-7 form via the NHTSA import library.",importCategory),
  fed("federal-epa3520","Vehicle emissions import declaration","3520-1","EPA","official-pdf","https://www.epa.gov/system/files/documents/2024-08/form3520-1-2024-08-secured-enabled.pdf","For applicable imported vehicles; verify current EPA edition before submission.",importCategory),
  fed("federal-cbp7501","Customs entry summary","7501","CBP","official-guidance","https://www.help.cbp.gov/s/article/Article1176?language=en_US","Obtain actual issued entry summary and applicable import evidence; a blank PDF is not proof.",importCategory),
  ...([
    ["industry-northland","Northland NIADA — Minnesota forms","Northland NIADA","licensed-catalog","https://northlandsupplystore.com/collections/forms-minnesota","Review or purchase applicable Minnesota dealer forms; permission needed for digital integration."],
    ["industry-mada","MADA — dealership supplies and forms","MADA","licensed-catalog","https://shop.mada.org/","Authorized original forms and dealer supplies; confirm licensing and order requirements."],
    ["industry-reynolds","Reynolds LAW F&I library","Reynolds and Reynolds","licensed-catalog","https://www.reyrey.com/document-services/law-fi-library","Licensed state-specific contracts and lender documents; no reproduction."],
    ["industry-niada","NIADA - independent dealer resources","NIADA","industry-reference","https://niada.com/","Independent dealer education and compliance resources; reference only."],
    ["industry-nada","NADA - inventory and dealership management","NADA","industry-reference","https://www.nada.org/nada/education-consulting/nada-academy/vehicle-inventory-and-marketing-management-training","Management education and inventory practices; not a form supplier."],
    ["industry-mada-secure","MADA - secure reassignment supplies","MADA","licensed-catalog","https://shop.mada.org/products/mn-secure-reassignment-form","Authorized dealer stock; active Minnesota dealer license required. Do not reproduce."],
    ["industry-dealercenter","DealerCenter — forms library reference","DealerCenter","licensed-catalog","https://get.dealercenter.com/dms/","Benchmark only; subscription access does not grant redistribution rights."],
    ["industry-fi-tools","F&I Tools — free industry forms reference","F&I Tools","industry-reference","https://www.factorywarrantylist.com/forms.html","Provider allows use subject to its footer requirement; confirm digital integration rights and Minnesota suitability."],
  ].map(([id,label,agency,kind,url,notes])=>({id,label,agency,kind:kind as InventoryExternalKind,url,notes,formId:"Catalog",category:"Industry resources",group:"Industry" as const})))
];
export function externalSourceAction(kind:InventoryExternalKind|undefined) {
  switch(kind) {
    case "official-pdf": return "Open official PDF";
    case "official-guidance": return "Open official guidance";
    case "official-portal": return "Find official form / portal";
    case "secure-original": return "Original form instructions";
    case "licensed-catalog": return "Open provider catalog";
    case "industry-reference": return "Open reference";
    default: return "Open source";
  }
}
export function externalSourceStatus(kind:InventoryExternalKind|undefined) {
  switch(kind) {
    case "official-pdf": return "Official PDF";
    case "official-guidance": return "Official guidance";
    case "official-portal": return "Official portal";
    case "secure-original": return "Secure original required";
    case "licensed-catalog": return "License / purchase required";
    case "industry-reference": return "Reference only";
    default: return "Source available";
  }
}
