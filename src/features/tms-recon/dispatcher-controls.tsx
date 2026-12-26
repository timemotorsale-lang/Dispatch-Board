"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import styles from "./recon-board.module.css";

type State={locationId:string;date:string;version:number;source:"DUTY"|"FALLBACK"|"UNASSIGNED";dispatcherName:string|null;reason:string;confirmedAt:string|null;canConfirm:boolean;expectedSourceId:string|null};
export function DispatcherControls({locationId}:{locationId:string}){
  const router=useRouter(),[data,setData]=useState<State|null>(null),[busy,setBusy]=useState(false),[pending,setPending]=useState<string|null>(null),[notice,setNotice]=useState("");
  const endpoint="/api/recon-board/dispatcher";
  async function load(){
    setBusy(true);
    try{
      const response=await fetch(`${endpoint}?locationId=${encodeURIComponent(locationId)}`,{cache:"no-store"});
      const body=await response.json();
      if(!response.ok)throw new Error(body.error??"Dispatcher status unavailable.");
      setData(body);
    }catch(error){setData(null);setNotice(error instanceof Error?error.message:"Dispatcher status unavailable.");}
    finally{setBusy(false);}
  }
  async function submit(reason?:string){
    if(busy||(!pending&&(!data?.canConfirm||!data.expectedSourceId)))return;
    const body=pending??JSON.stringify({locationId,date:data?.date,expectedSource:data?.source,expectedSourceId:data?.expectedSourceId,expectedVersion:data?.version,idempotencyKey:crypto.randomUUID(),reason});
    setPending(body);setBusy(true);setNotice("");
    try{
      const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body});
      const result=await response.json();
      if(response.ok&&result.result?.confirmedAt){setPending(null);setNotice("Responsibility confirmed.");await load();router.refresh();}
      else{setNotice(result.error??"Result not confirmed.");if(response.status<500){setPending(null);await load();}}
    }catch{setNotice("Result not confirmed. Retry the same request.");}
    finally{setBusy(false);}
  }
  return <details className={styles.details} onToggle={event=>{if(event.currentTarget.open&&!busy&&!pending)void load();}}>
    <summary>Dispatcher responsibility</summary>
    {busy&&!data&&<p role="status">Checking current duty…</p>}
    {data&&<><p><strong>{data.dispatcherName??"Unassigned"}</strong> · {data.source==="DUTY"?"Scheduled duty":data.source==="FALLBACK"?"Manager fallback":"Not verified"} · {data.confirmedAt?"Confirmed":"Not confirmed"}</p>
    {data.canConfirm&&!pending&&<form onSubmit={event=>{event.preventDefault();void submit(String(new FormData(event.currentTarget).get("reason")??""));}}><label>Confirmation note <input name="reason" maxLength={450} required disabled={busy}/></label><button className={styles.button} type="submit" disabled={busy}>Confirm today&apos;s responsibility</button></form>}</>}
    {pending&&<button type="button" className={styles.button} disabled={busy} onClick={()=>void submit()}>Retry same request</button>}
    {notice&&<p role="status">{notice}</p>}
    {!pending&&!busy&&<button type="button" className={styles.button} onClick={()=>void load()}>Refresh status</button>}
  </details>;
}
