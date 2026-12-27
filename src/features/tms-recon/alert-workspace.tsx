"use client";
import Link from "next/link";
import {useRouter} from "next/navigation";
import {useState} from "react";
import type {listReconAlerts} from "@/server/tms-recon/alert-service";
import styles from "./recon-board.module.css";

import type {getReconStaffSummaryPreference} from "@/server/tms-recon/staff-summary";
type StaffSummary=Awaited<ReturnType<typeof getReconStaffSummaryPreference>>;
type Alert=Awaited<ReturnType<typeof listReconAlerts>>[number];
const format=(value:string)=>new Intl.DateTimeFormat("en-US",{timeZone:"America/Chicago",dateStyle:"medium",timeStyle:"short"}).format(new Date(value));
export function AlertWorkspace({alerts,includeAcknowledged,staffSummary}:{alerts:Alert[];includeAcknowledged:boolean;staffSummary?:StaffSummary}){
  const router=useRouter();
  const [busy,setBusy]=useState<string|null>(null),[message,setMessage]=useState("");
  async function acknowledge(alert:Alert){
    setBusy(alert.key);setMessage("");
    try{
      const response=await fetch("/api/recon-board/alerts/"+alert.key,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({expectedVersion:alert.version,idempotencyKey:crypto.randomUUID()})});
      if(!response.ok)throw new Error((await response.json()).error??"Unable to acknowledge.");
      router.refresh();
    }catch(error){setMessage(error instanceof Error?error.message:"Unable to acknowledge.");}
    finally{setBusy(null);}
  }
  async function toggleSummary(){
    if(!staffSummary)return;
    setBusy("staff-summary");setMessage("");
    try{const response=await fetch("/api/recon-board/staff-summary",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({optedIn:!staffSummary.optedIn,expectedVersion:staffSummary.version,idempotencyKey:crypto.randomUUID(),mode:staffSummary.mode})});if(!response.ok)throw new Error((await response.json()).error??"Unable to save summary preference.");router.refresh();}
    catch(error){setMessage(error instanceof Error?error.message:"Unable to save summary preference.");}finally{setBusy(null);}
  }
  const groups=new Map<string,Alert[]>();
  for(const alert of alerts){const key=alert.noiseGroupKey??alert.key;const members=groups.get(key)??[];members.push(alert);groups.set(key,members);}
  const article=(alert:Alert)=><article className={styles.details} key={alert.key}><div className={styles.header}><div><strong>{alert.label}</strong><div className={styles.meta}>{alert.repairOrderNumber} · {format(alert.occurredAt)} · {alert.state==="ACKNOWLEDGED"?"Acknowledged":alert.assigned?alert.route==="GM"?"Assigned to GM":"Assigned":"Routing unverified"}</div></div><div className={styles.actions}><Link className={styles.button} href={"/recon-board?q="+encodeURIComponent(alert.repairOrderNumber)}>Open RO</Link>{alert.state==="OPEN"&&<button className={styles.button} disabled={busy!==null} onClick={()=>void acknowledge(alert)}>Acknowledge</button>}</div></div></article>;
  return <main className={styles.workspace}>
    <header className={styles.header}><div><h1>Internal alerts</h1><span className={styles.meta}>{alerts.filter(a=>a.state==="OPEN").length} open</span></div><div className={styles.actions}><Link className={styles.button} href="/recon-board">Back to board</Link><Link className={styles.button} href={includeAcknowledged?"/recon-board/alerts":"/recon-board/alerts?acknowledged=1"}>{includeAcknowledged?"Open only":"Include acknowledged"}</Link></div></header>
    {staffSummary&&<article className={styles.details}><div className={styles.header}><div><strong>{staffSummary.mode==="LIVE"?"Morning summary email (approved canary)":"Morning summary simulation"}</strong><div className={styles.meta}>{staffSummary.locationName} · {staffSummary.recipientMasked} · {staffSummary.optedIn?"Opted in":"Opted out"} · {staffSummary.mode==="LIVE"?"Summary counts only":"No email sent"}</div>{staffSummary.recent&&<div className={styles.meta}>{staffSummary.mode==="LIVE"?("Last: "+(staffSummary.recent.state==="SENT"?"Provider accepted (delivery unverified)":staffSummary.recent.state.replaceAll("_"," ").toLowerCase())):"Last simulation"} {staffSummary.recent.day} · {staffSummary.recent.counts.open} open alerts · {staffSummary.recent.counts.approval} approval · {staffSummary.recent.counts.overdue} overdue · {staffSummary.recent.counts.repeatQc} repeat QC</div>}</div><button className={styles.button} disabled={busy!==null} onClick={()=>void toggleSummary()}>{staffSummary.optedIn?"Withdraw opt-in":staffSummary.mode==="LIVE"?"Opt in to email":"Opt in"}</button></div></article>}
    {message&&<p role="alert">{message}</p>}
    {alerts.length===0&&<p>No alerts in this view.</p>}
    {[...groups].map(([key,members])=>members.length===1?article(members[0]):<details className={`${styles.details} ${styles.alertGroup}`} key={key}><summary style={{display:"list-item"}}><strong>{members.length} {members[0].kind==="ASSIGNMENT"?"repair assignments":"parts receipts"}</strong> · {members[0].repairOrderNumber} · within 30 minutes</summary>{members.map(article)}</details>)}
  </main>;
}
