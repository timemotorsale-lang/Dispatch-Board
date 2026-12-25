import { createHash } from "node:crypto";
import { serviceInvoiceBalance, validateBillingEntry, type BillingEntry } from "@/lib/service-billing";
import { validateCreditComponents, type CreditComponents } from "@/lib/service-credit";

export type CostPackage = { id:string; repairOrderId:string; organizationId:string; status:string; generatedAt:Date; mismatchCodes:unknown; sourceSnapshot:unknown; authorizedTotalCents:number; installedPartsCostCents:number; clockedLaborMinutes:number };
export type CostInvoice = { id:string; packageId:string; repairOrderId:string; organizationId:string; invoiceNumber:string; status:string; issuedAt:Date; currency:string; subtotalCents:number; discountCents:number; taxCents:number; totalCents:number; sourceFingerprint:string; ledger:unknown; entries:(BillingEntry & {evidence:unknown; occurredAt:Date})[] };
export type CostOrder = { id:string; organizationId:string; number:string; vehicle:string; origin:string; locationId?:string; vehicleId?:string; closedAt:Date; closure:{id?:string; version?:number; type:string; resultingStage:string; occurredAt:Date; invoicePackageId:string|null; keysVerified:boolean; handoffEvidence:unknown; package:CostPackage|null}|null; invoices:CostInvoice[]; jobs:{authorizationId:string; estimateVersionId:string; authorizedLineKey:string; status:string; installations:{id:string; quantity:number; unitCostCents:number; partNumber:string; occurredAt:Date}[]; clocks:{state:string; accumulatedMinutes:number; finishedAt:Date|null}[]}[]; comebacks:{status:string; responsibility:string; actualCostCents:number|null; reportedAt:Date; resolvedAt:Date|null}[] };
const object=(v:unknown):Record<string,unknown>|null=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
const whole=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const text=(v:unknown):v is string=>typeof v==="string"&&v.trim().length>0;
function commercial(value:unknown){
  const c=object(value); if(!c||c.version!=="stored-estimate-allocation-v1"||!Array.isArray(c.lines)||!c.lines.length)return null;
  const {subtotalCents,discountCents,taxCents,totalCents,laborSubtotalCents,partsSubtotalCents,feeSubtotalCents,proposedMinutes}=c;
  if(!whole(subtotalCents)||!whole(discountCents)||!whole(taxCents)||!whole(totalCents)||!whole(laborSubtotalCents)||!whole(partsSubtotalCents)||!whole(feeSubtotalCents)||!whole(proposedMinutes)||discountCents>subtotalCents||subtotalCents-discountCents+taxCents!==totalCents)return null;
  const lines:{key:string;type:string;totalCents:number;taxable:boolean;minutes:number;quantity:number;partNumber:string|null;laborLineKey:string|null}[]=[];
  for(const raw of c.lines){const l=object(raw);if(!l||!text(l.key)||typeof l.type!=="string"||!["LABOR","PART","FEE"].includes(l.type)||!whole(l.totalCents)||!whole(l.quantity)||l.quantity===0||!whole(l.unitPriceCents)||l.quantity*l.unitPriceCents!==l.totalCents||lines.some(x=>x.key===l.key))return null;const minutes=l.laborGuideMinutes??0;if(!whole(minutes))return null;lines.push({key:l.key,type:l.type,totalCents:l.totalCents,taxable:l.taxable===true,minutes,quantity:l.quantity,partNumber:typeof l.partNumber==="string"?l.partNumber:null,laborLineKey:typeof l.laborLineKey==="string"?l.laborLineKey:null});}
  const sum=(type:string)=>lines.filter(l=>l.type===type).reduce((n,l)=>n+l.totalCents,0);
  if(sum("LABOR")!==laborSubtotalCents||sum("PART")!==partsSubtotalCents||sum("FEE")!==feeSubtotalCents||laborSubtotalCents+partsSubtotalCents+feeSubtotalCents!==subtotalCents||lines.filter(l=>l.type==="LABOR").reduce((n,l)=>n+l.minutes,0)!==proposedMinutes)return null;
  return {lines,subtotalCents,discountCents,taxCents,totalCents,laborSubtotalCents,partsSubtotalCents,feeSubtotalCents,proposedMinutes};
}
function financial(order:CostOrder,p:CostPackage, snapshot:Record<string,unknown>, c:NonNullable<ReturnType<typeof commercial>>,asOf:Date){
  if(order.origin!=="CUSTOMER_REPAIR")return null;
  const posted=order.invoices.filter(i=>i.status==="POSTED");if(posted.length!==1)return null;
  const invoice=posted[0],ledger=object(invoice.ledger),commercialInvoice=commercial(invoice.ledger);
  if(invoice.packageId!==p.id||invoice.repairOrderId!==order.id||invoice.organizationId!==order.organizationId||invoice.currency!=="USD"||invoice.issuedAt<p.generatedAt||invoice.issuedAt>order.closedAt||invoice.sourceFingerprint!==snapshot.fingerprint||!commercialInvoice||JSON.stringify(commercialInvoice)!==JSON.stringify(c)||!ledger||ledger.estimateId!==snapshot.estimateId||ledger.authorizationId!==snapshot.authorizationId||ledger.measuredTechnicianMinutes!==p.clockedLaborMinutes||invoice.subtotalCents!==c.subtotalCents||invoice.discountCents!==c.discountCents||invoice.taxCents!==c.taxCents||invoice.totalCents!==c.totalCents)return null;
  if(invoice.entries.some(e=>e.occurredAt<invoice.issuedAt||e.occurredAt>asOf||e.occurredAt>order.closedAt))return null;
  try{
    if(serviceInvoiceBalance(invoice,invoice.entries).balanceCents!==0)return null; const prior:BillingEntry[]=[]; for(const e of invoice.entries){if(e.kind==="VOID")return null;validateBillingEntry(invoice,prior,e,asOf);prior.push(e);}
    const credits:CreditComponents[]=[];
    for(const e of invoice.entries.filter(e=>e.kind==="CREDIT"))credits.push(validateCreditComponents(invoice,credits,object(e.evidence)?.components,e.amountCents,c.lines));
    const net=c.subtotalCents-c.discountCents-credits.reduce((n,x)=>n+x.subtotalCents-x.discountCents,0);
    return net>=0?{net,number:invoice.invoiceNumber}:null;
  }catch{return null;}
}
export function buildRepairCostReport(orders:CostOrder[],asOf:Date,rateCents:number|null){
  const rows=orders.map(o=>{
    const closure=o.closure,p=closure?.package,snapshot=object(p?.sourceSnapshot),c=commercial(snapshot?.commercial);
    const valid=!!(closure&&p&&snapshot&&c&&closure.type==="CLOSED"&&closure.resultingStage==="CLOSED"&&closure.occurredAt.getTime()===o.closedAt.getTime()&&closure.keysVerified&&Array.isArray(closure.handoffEvidence)&&closure.handoffEvidence.length&&closure.invoicePackageId===p.id&&p.organizationId===o.organizationId&&p.repairOrderId===o.id&&["READY","ACCEPTED"].includes(p.status)&&p.generatedAt<=o.closedAt&&Array.isArray(p.mismatchCodes)&&p.mismatchCodes.length===0&&text(snapshot.fingerprint)&&text(snapshot.estimateId)&&text(snapshot.authorizationId)&&snapshot.billingMode===(o.origin==="CUSTOMER_REPAIR"?"NATIVE":"INTERNAL_COST")&&p.authorizedTotalCents===c.totalCents&&whole(p.installedPartsCostCents)&&whole(p.clockedLaborMinutes));
    const billed=valid&&p&&snapshot&&c?financial(o,p,snapshot,c,asOf):null;
    const comparable=valid&&p&&snapshot&&c?c.lines.filter(l=>l.type==="LABOR"):[];
    const jobs=comparable.map(l=>o.jobs.filter(j=>j.authorizationId===snapshot?.authorizationId&&j.estimateVersionId===snapshot?.estimateId&&j.authorizedLineKey===l.key&&j.status==="QC_PASSED"));
    const clockComplete=!!(valid&&p&&c&&comparable.length&&comparable.every(l=>l.minutes>0)&&jobs.every(js=>js.length===1&&js[0].clocks.length>0&&js[0].clocks.every(clock=>clock.state==="FINISHED"&&clock.finishedAt&&clock.finishedAt<=p.generatedAt&&whole(clock.accumulatedMinutes)))&&jobs.flatMap(js=>js[0].clocks).reduce((n,clock)=>n+clock.accumulatedMinutes,0)===p.clockedLaborMinutes);
    const realized=o.comebacks.filter(x=>["RESOLVED","CLOSED"].includes(x.status)&&x.reportedAt>=o.closedAt&&x.resolvedAt&&x.resolvedAt>=x.reportedAt&&x.resolvedAt<=asOf&&whole(x.actualCostCents));
    const scopedJobs=valid&&c?o.jobs.filter(j=>j.authorizationId===snapshot?.authorizationId&&j.estimateVersionId===snapshot?.estimateId&&j.status==="QC_PASSED"&&c.lines.some(l=>l.key===j.authorizedLineKey)):[];
    const installs=scopedJobs.flatMap(j=>j.installations),used=new Map<string,number>();
    const partsComplete=!!(valid&&p&&c&&installs.every(i=>whole(i.quantity)&&i.quantity>0&&whole(i.unitCostCents)&&i.occurredAt<=p.generatedAt)&&installs.reduce((n,i)=>n+i.quantity*i.unitCostCents,0)===p.installedPartsCostCents&&c.lines.filter(l=>l.type==="PART").every(l=>{
      if(!l.partNumber?.trim()||/^(N\/?A|UNKNOWN|TMS-P-\d{6}-\d{6})$/i.test(l.partNumber.trim()))return false;
      const linked=l.laborLineKey?scopedJobs.filter(j=>j.authorizedLineKey===l.laborLineKey):scopedJobs.length===1?scopedJobs:[];
      let remaining=l.quantity;for(const i of linked.flatMap(j=>j.installations).filter(i=>i.partNumber.trim().toUpperCase()===l.partNumber!.trim().toUpperCase())){const qty=Math.min(remaining,Math.max(0,i.quantity-(used.get(i.id)??0)));used.set(i.id,(used.get(i.id)??0)+qty);remaining-=qty;}return remaining===0;
    }));
    const parts=valid&&p?p.installedPartsCostCents:null, minutes=valid&&p?p.clockedLaborMinutes:null;
    const partial=billed&&parts!==null&&partsComplete?billed.net-parts:null;
    const laborScenario=rateCents!==null&&clockComplete&&minutes!==null?Math.round(minutes*rateCents/60):null;
    return {id:o.id,number:o.number,vehicle:o.vehicle,vehicleId:o.vehicleId??null,locationId:o.locationId??null,origin:o.origin,closureEventId:valid?closure!.id??null:null,closureVersion:valid?closure!.version??null:null,basisFingerprint:valid?costBasisHash({orderId:o.id,locationId:o.locationId,vehicleId:o.vehicleId,origin:o.origin,closedAt:o.closedAt,closure:o.closure,jobs:o.jobs,invoices:o.invoices}):null,closedAt:o.closedAt.toISOString(),packageId:valid?p!.id:null,invoice:billed?.number??null,net:billed?.net??null,parts,partsComplete,minutes,proposed:clockComplete?c!.proposedMinutes:null,partial,scenario:partial!==null&&laborScenario!==null?partial-laborScenario:null,laborScenario,comebackCost:realized.length?realized.reduce((sum,x)=>sum+x.actualCostCents!,0):null,comebackCount:realized.length,comebackDealershipCost:realized.filter(x=>x.responsibility==="DEALERSHIP").reduce((sum,x)=>sum+x.actualCostCents!,0),issue:!valid?"Closure cost evidence missing":o.origin==="CUSTOMER_REPAIR"&&!billed?"Invoice evidence missing or unreconciled":!partsComplete?"Parts evidence incomplete":!clockComplete?"Incomplete labor timing":null};
  });
  const sum=(key:"net"|"parts"|"minutes"|"proposed"|"partial"|"scenario"|"laborScenario"|"comebackCost")=>{const measured=rows.filter(r=>r[key]!==null);return {count:measured.length,total:measured.length?measured.reduce((n,r)=>n+r[key]!,0):null};};
  const paired=rows.filter(r=>r.proposed!==null&&r.minutes!==null);
  return {rows,orders:rows.length,net:sum("net"),parts:sum("parts"),partial:sum("partial"),scenario:sum("scenario"),laborScenario:sum("laborScenario"),minutes:sum("minutes"),comebackCost:sum("comebackCost"),comebackCases:rows.reduce((n,r)=>n+r.comebackCount,0),comebackDealershipCost:rows.reduce((n,r)=>n+r.comebackDealershipCost,0),paired:{count:paired.length,planned:paired.reduce((n,r)=>n+r.proposed!,0),actual:paired.reduce((n,r)=>n+r.minutes!,0)},exceptions:rows.filter(r=>r.issue).length};
}


// Stable across database row ordering; all source evidence is still included.
export function costBasisHash(value:unknown):string {
  function canonical(v:unknown):unknown {
    if(v instanceof Date)return v.toISOString();
    if(Array.isArray(v))return v.map(canonical).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
    if(v&&typeof v==="object")return Object.fromEntries(Object.entries(v).filter(([,x])=>x!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,canonical(x)]));
    return v;
  }
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
