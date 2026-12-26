"use client";
import {useState} from "react";
import {useRouter} from "next/navigation";
import styles from "./recon-board.module.css";

const risks=[["structural","Structural"],["airbagRestraint","Airbag / restraint"],["flood","Flood"],["highVoltage","High voltage"]] as const;
export function TrackAssessment({id,version,stale}:{id:string;version:number;stale:boolean}) {
  const router=useRouter();
  const [pending,setPending]=useState<{body:string}|null>(null);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  async function submit(data:FormData) {
    if(busy)return;
    const value=(key:string)=>String(data.get(key)??"");
    const number=(key:string)=>value(key)===""?null:Number(value(key));
    const choice=(key:string)=>value(key)||null;
    const risk=Object.fromEntries(risks.map(([key])=>[key,choice(key)===null?null:choice(key)==="yes"]));
    const body=pending?.body??JSON.stringify({expectedVersion:version,idempotencyKey:crypto.randomUUID(),reason:value("reason"),complexity:choice("complexity"),expectedCompletionBusinessMinutes:number("completion"),expectedPartsWaitBusinessDays:number("parts"),subletStatus:choice("sublet"),risk,override:value("override")==="on"});
    setPending({body});setBusy(true);setNotice("");
    try {const response=await fetch(`/api/recon-board/${encodeURIComponent(id)}/assessment`,{method:"POST",headers:{"Content-Type":"application/json"},body});const result=await response.json();if(response.ok&&result.result?.track){setNotice(`Assessment saved: ${result.result.track}.`);setPending(null);router.refresh();}else{setNotice(result.error??"Assessment not confirmed.");if(response.status<500)setPending(null);}}
    catch{setNotice("Result uncertain. Retry the same request or review the latest card.");}finally{setBusy(false);}
  }
  return <details className={styles.details}><summary>{stale?"Review changed evidence":"Assess recon track"}</summary><form className={styles.settings} onSubmit={e=>{e.preventDefault();void submit(new FormData(e.currentTarget));}}><p className={styles.meta}>Diagnosis, cost and labor come from the saved repair record. Unknown answers remain unknown.</p><fieldset disabled={busy||!!pending} className={styles.assessmentFields}>
    <label>Complexity<select name="complexity"><option value="">Unknown</option><option value="STRAIGHTFORWARD">Straightforward</option><option value="COMPLEX">Complex</option></select></label>
    <label>Expected completion (business min)<input type="number" name="completion" min="0" max="525600" placeholder="Unknown" /></label>
    <label>Parts wait (business days)<input type="number" name="parts" min="0" max="365" step="any" placeholder="Unknown" /></label>
    <label>Sublet<select name="sublet"><option value="">Unknown</option><option value="NOT_REQUIRED">Not required</option><option value="AVAILABLE">Available</option><option value="UNAVAILABLE">Unavailable</option></select></label>
    {risks.map(([key,label])=><label key={key}>{label} concern<select name={key}><option value="">Unknown</option><option value="no">No</option><option value="yes">Yes</option></select></label>)}
    <label>Assessment reason<input name="reason" required maxLength={450}/></label><label className={styles.meta}><input type="checkbox" name="override"/> GM exception (if eligible)</label>
  </fieldset><button className={styles.button} type="submit" disabled={busy}>{busy?"Saving…":pending?"Retry assessment":"Save assessment"}</button>{notice&&<p role="status">{notice}</p>}</form></details>;
}
