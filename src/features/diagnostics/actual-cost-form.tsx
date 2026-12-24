"use client";
import { useActionState,useState } from "react";
import { costCategories,type ActualCosts } from "@/server/diagnostics/repair-actual-cost-domain";
import styles from "./repair-cost-view.module.css";

export function ActualCostForm({action,requestId,basisFingerprint,version,prior}:{action:(state:{error:string},form:FormData)=>Promise<{error:string}>;requestId:string;basisFingerprint:string;version:number;prior:ActualCosts|null}){
 const [state,submit,pending]=useActionState(action,{error:""});
 const [values,setValues]=useState<Record<string,string>>(()=>Object.fromEntries([...costCategories.map(([k])=>k),"warranty","partsBudget"].flatMap(key=>{const c=prior?.[key as keyof Omit<ActualCosts,"attested">];return [[key,c?(c.cents/100).toFixed(2):""],[key+"Reference",c?.reference??""]];})));
 const [confirmed,setConfirmed]=useState(false);
 const change=(key:string,value:string)=>setValues(previous=>({...previous,[key]:value}));
 const field=(key: keyof Omit<ActualCosts,"attested">,label:string,required=true)=><div className={styles.costInput} key={key}><label>{label}<input name={key} inputMode="decimal" type="number" min="0" max="1000000" step=".01" required={required} value={values[key]??""} onChange={e=>change(key,e.target.value)} placeholder="0.00"/></label><label>{label} — evidence<input name={key+"Reference"} required={required} maxLength={300} value={values[key+"Reference"]??""} onChange={e=>change(key+"Reference",e.target.value)} placeholder="Invoice / payroll reference or reason for zero"/></label></div>;
 return <form action={submit} className={styles.actualForm}><input type="hidden" name="requestId" value={requestId}/><input type="hidden" name="basisFingerprint" value={basisFingerprint}/><input type="hidden" name="expectedVersion" value={version}/><p>Use allocated actual costs, not estimates. Enter 0 with a reason when no cost applies.</p>
 {costCategories.map(([key,label])=>field(key,label))}
 {field("warranty","Warranty expense (included above)")}
 <details open={!!prior?.partsBudget}><summary>Parts budget (optional)</summary>{field("partsBudget","Approved procurement budget",false)}</details>
 <label className={styles.confirm}><input type="checkbox" name="attested" value="yes" required checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I reviewed the evidence and confirmed every direct expense is allocated once, with no duplicate charges.</label>
 {state.error&&<p role="alert" className={styles.exception}>{state.error}</p>}<button className={styles.save} disabled={pending} type="submit">{pending?"Saving…":"Save verified costs"}</button>
 </form>;
}
