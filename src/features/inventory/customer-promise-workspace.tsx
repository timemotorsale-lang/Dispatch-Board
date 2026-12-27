"use client";
import {useRef,useState,type FormEvent} from "react";
import Link from "next/link";
import type {CustomerPromiseView} from "@/server/repair-order/customer-promise-service";
import styles from "./customer-promise-workspace.module.css";
const display=(value:string|null)=>value?new Date(value).toLocaleString("en-US",{timeZone:"America/Chicago",dateStyle:"short",timeStyle:"short"}):"Not recorded";
export function CustomerPromiseWorkspace({initial,back}:{initial:CustomerPromiseView;back:string}){
  const [data,setData]=useState(initial),[date,setDate]=useState(""),[channel,setChannel]=useState("PHONE"),[reason,setReason]=useState(""),[evidence,setEvidence]=useState(""),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState(false);
  const request=useRef<{signature:string;key:string}|null>(null);
  const path=`/api/repair-orders/${encodeURIComponent(data.id)}/customer-promise`;
  async function refresh(){const response=await fetch(path,{cache:"no-store"});if(!response.ok)throw new Error("Unable to refresh promise history.");setData(await response.json());}
  async function submit(event:FormEvent){
    event.preventDefault();if(pending)return;setPending(true);setMessage("");setError(false);
    try{
      const payload={expectedVersion:data.history.version,promisedAt:new Date(date).toISOString(),channel,reason,contactEvidence:evidence,customerContactConfirmed:confirmed};
      const signature=JSON.stringify(payload);if(!request.current||request.current.signature!==signature)request.current={signature,key:crypto.randomUUID()};
      const response=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...payload,idempotencyKey:request.current.key})});
      const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(typeof result.error==="string"?result.error:"Promise revision could not be saved.");
      await refresh();request.current=null;setDate("");setReason("");setEvidence("");setConfirmed(false);setMessage("Customer promise revision recorded.");
    }catch(e){setError(true);setMessage(e instanceof Error?e.message:"Save outcome uncertain. Retry the same submission.");}finally{setPending(false);}
  }
  return <main className={styles.workspace}>
    <header><Link href={back}>Back to repair work</Link><h1>Customer promise <span>{data.reference}</span></h1></header>
    <section className={styles.metrics} aria-label="Promise summary">
      <div><small>Original intake promise</small><strong>{display(data.history.originalPromiseAt)}</strong></div>
      <div><small>Current customer commitment</small><strong>{data.history.state==="UNAVAILABLE"?"History requires review":display(data.history.currentPromiseAt)}</strong>{data.history.state==="REVISED"&&<small>Revision {data.history.version}</small>}</div>
      <div><small>Internal work target</small><strong>{display(data.targetAt)}</strong></div>
    </section>
    {data.canRevise?<section className={styles.card}><h2>Record updated customer commitment</h2><p>Record an agreed commitment after contacting the customer. This does not contact the customer, alter the original intake record or reschedule work.</p><form className={styles.form} onSubmit={submit}>
      <label>New promise (device local time)<input type="datetime-local" value={date} onChange={e=>setDate(e.target.value)} required disabled={pending}/></label>
      <label>Contact channel<select value={channel} onChange={e=>setChannel(e.target.value)} disabled={pending}><option value="PHONE">Phone</option><option value="IN_PERSON">In person</option><option value="SMS">SMS</option><option value="EMAIL">Email</option></select></label>
      <label>Reason for revision<input required maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} disabled={pending}/></label>
      <label>Contact evidence / reference<input required maxLength={300} value={evidence} onChange={e=>setEvidence(e.target.value)} disabled={pending} placeholder="Contact record or brief reference"/></label>
      <label className={styles.confirm}><input type="checkbox" checked={confirmed} required onChange={e=>setConfirmed(e.target.checked)} disabled={pending}/>I contacted the customer and recorded their agreement to the new commitment.</label>
      <div className={styles.actions}><button type="submit" disabled={pending||!confirmed}>{pending?"Saving...":"Save promise revision"}</button><button type="button" disabled={pending} onClick={async()=>{setMessage("");try{await refresh();request.current=null;}catch(e){setError(true);setMessage(String(e));}}}>Refresh history</button></div>
    </form>{message&&<p role={error?"alert":"status"}>{message}</p>}</section>:<p>Read-only. An authorized advisor or manager can revise an open customer repair with complete evidence.</p>}
    <section className={styles.card}><h2>Revision history <small>(Central time)</small></h2>{data.history.revisions.length?<ul className={styles.history}>{[...data.history.revisions].reverse().map(r=><li key={r.version}><strong>v{r.version} {display(r.promisedAt)}</strong><small>Recorded {display(r.occurredAt)} · Previous: {display(r.priorPromiseAt)}</small>{"channel" in r&&typeof r.channel==="string"&&"reason" in r&&typeof r.reason==="string"&&"contactEvidence" in r&&typeof r.contactEvidence==="string"&&<small>{r.channel.replace("_"," ")} · {r.reason} · {r.contactEvidence}</small>}</li>)}</ul>:<p>No verified revision records.</p>}</section>
  </main>;
}
