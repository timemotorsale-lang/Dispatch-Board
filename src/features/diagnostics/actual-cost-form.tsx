"use client";
import {useActionState,useState} from "react";
import {costCategories,type ActualCosts} from "@/server/diagnostics/repair-actual-cost-domain";
import {calculateTechnicianAllocation,type CostAssistance,type SourceCandidate} from "@/server/diagnostics/repair-cost-assistance-domain";
import styles from "./repair-cost-view.module.css";

const money=(cents:number)=>new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(cents/100);
export function ActualCostForm({action,requestId,basisFingerprint,version,prior,assistance,priorPrepared=[]}:{action:(state:{error:string},form:FormData)=>Promise<{error:string}>;requestId:string;basisFingerprint:string;version:number;prior:ActualCosts|null;assistance:CostAssistance|null;priorPrepared?:string[]}){
 const [state,submit,pending]=useActionState(action,{error:""});
 const [values,setValues]=useState<Record<string,string>>(()=>Object.fromEntries([...costCategories.map(([k])=>k),"warranty","partsBudget"].flatMap(key=>{const c=priorPrepared.includes(key)?null:prior?.[key as keyof Omit<ActualCosts,"attested">];return [[key,c?(c.cents/100).toFixed(2):""],[key+"Reference",c?.reference??""]];})));
 const [confirmed,setConfirmed]=useState(false);
 const [rates,setRates]=useState<Record<string,string>>({});
 const [appliedRates,setAppliedRates]=useState("");
 const [sourceTokens,setSourceTokens]=useState({parts:"",vendor:""});
 const rateRequest=(assistance?.labor??[]).map(c=>({id:c.technicianId,rate:rates[c.technicianId]??""}));
 const allocation=calculateTechnicianAllocation(assistance?.labor??[],rateRequest);
 const update=(key:string,value:string)=>setValues(previous=>({...previous,[key]:value}));
 const change=(key:string,value:string)=>{
   update(key,value);setConfirmed(false);
   if(key==="labor")setAppliedRates("");
   if(key==="parts"||key==="partsReference")setSourceTokens(p=>({...p,parts:""}));
   if(key==="vendor"||key==="vendorReference")setSourceTokens(p=>({...p,vendor:""}));
 };
 const applyCandidate=(key:"parts"|"vendor",candidate:SourceCandidate)=>{
   if(candidate.status!=="AVAILABLE"||candidate.cents===null)return;
   setValues(p=>({...p,[key]:(candidate.cents!/100).toFixed(2),[key+"Reference"]:candidate.reference}));
   setSourceTokens(p=>({...p,[key]:candidate.token}));setConfirmed(false);
 };
 const field=(key:keyof Omit<ActualCosts,"attested">,label:string,required=true)=><div className={styles.costInput} key={key}><label>{label}<input name={key} inputMode="decimal" type="number" min="0" max="1000000" step=".01" required={required} value={values[key]??""} onChange={e=>change(key,e.target.value)} placeholder="0.00"/></label><label>{label} - evidence<input name={key+"Reference"} required={required} maxLength={300} value={values[key+"Reference"]??""} onChange={e=>change(key+"Reference",e.target.value)} placeholder="Invoice / payroll reference or reason for zero"/></label></div>;
 return <form action={submit} className={styles.actualForm}>
 <input type="hidden" name="requestId" value={requestId}/><input type="hidden" name="basisFingerprint" value={basisFingerprint}/><input type="hidden" name="expectedVersion" value={version}/>
 <input type="hidden" name="laborRates" value={appliedRates}/><input type="hidden" name="laborSourceToken" value={appliedRates?assistance?.laborToken??"":""}/><input type="hidden" name="partsSourceToken" value={sourceTokens.parts}/><input type="hidden" name="vendorSourceToken" value={sourceTokens.vendor}/>
 {!!priorPrepared.length&&<small>Reapply previous source-assisted costs or enter updated verified amounts.</small>}
 {!assistance&&<small>Source preparation unavailable. Use verified manual evidence below.</small>}{assistance&&<details className={styles.sourcePanel} open={!prior}><summary>Prepare costs from repair records</summary>
  <p>Review source costs before saving. No financial posting.</p>
  <div className={styles.sourceGrid}>
   <section className={styles.sourceCard}>
    <strong>Technician labor</strong>
    {assistance.labor.length?<><div className={styles.rateList}>{assistance.labor.map(clock=><label key={clock.technicianId}><span>{clock.name} <small>{(clock.minutes/60).toFixed(2)} h</small></span><input aria-label={"Cost rate for "+clock.name} type="number" min="0" max="10000" step=".01" inputMode="decimal" placeholder="$/h" value={rates[clock.technicianId]??""} onChange={e=>{setRates(p=>({...p,[clock.technicianId]:e.target.value}));setAppliedRates("");setConfirmed(false);}}/></label>)}</div>
    <div className={styles.sourceAction}><strong>{allocation?money(allocation.totalCents):"Enter cost rates"}</strong><button className={styles.sourceButton} type="button" disabled={!allocation||pending} onClick={()=>{if(allocation){update("labor",(allocation.totalCents/100).toFixed(2));setAppliedRates(JSON.stringify(rateRequest));setConfirmed(false);}}}>Use labor calculation</button></div>
    {appliedRates&&<small role="status">Applied · add payroll reference below.</small>}</>:<small>Complete authorized job clocks are not available. Enter verified labor allocation manually.</small>}
   </section>
   {(["parts","vendor"] as const).map(key=>{const candidate=assistance[key];return <section key={key} className={styles.sourceCard}><strong>{key==="parts"?"Supplier receipt evidence":"Vendor invoice evidence"}</strong>
   {candidate.status==="AVAILABLE"&&candidate.cents!==null?<><div className={styles.sourceAction}><strong>{money(candidate.cents)}</strong><button type="button" className={styles.sourceButton} disabled={pending} onClick={()=>applyCandidate(key,candidate)}>Use {key==="parts"?"parts":"vendor"} candidate</button></div><small>{key==="parts"?"Gross receipt cost · verify net cost":"Approved posted invoice lines"}</small><details><summary>Source evidence{candidate.sources?.length?" ("+candidate.sources.length+")":""}</summary><small>{candidate.detail}</small>{candidate.sources?.map(v=><small className={styles.sourceRecord} key={v.kind+":"+v.id}>{v.label}</small>)}</details>{sourceTokens[key]&&<small role="status">Applied · confirm below.</small>}</>:<><span className={styles.exception}>Manual reconciliation</span><small>{candidate.detail}</small></>}
   </section>;})}
  </div>
 </details>}
 <p>Use allocated actual costs, not estimates. Enter 0 with a reason when no cost applies.</p>
 {costCategories.map(([key,label])=>field(key,label))}
 {field("warranty","Warranty expense (included above)")}
 <details open={!!prior?.partsBudget}><summary>Parts budget (optional)</summary>{field("partsBudget","Approved procurement budget",false)}</details>
 <label className={styles.confirm}><input type="checkbox" name="attested" value="yes" required checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the evidence and confirmed every direct expense is allocated once, with no duplicate charges.</label>
 {state.error&&<p role="alert" className={styles.exception}>{state.error}</p>}<button className={styles.save} disabled={pending} type="submit">{pending?"Saving...":"Save verified costs"}</button>
 </form>;
}
