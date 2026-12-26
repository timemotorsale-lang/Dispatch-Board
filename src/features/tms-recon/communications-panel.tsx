"use client";
import { useState, useEffect, useCallback } from "react";
import type { getReconCommunications } from "@/server/tms-recon/communications/service";

type Model = Awaited<ReturnType<typeof getReconCommunications>>;
function approvalProof(value:string){const text=value.trim();return /^[A-Za-z0-9_-]{43}$/.test(text)?text:/^(?:https?:\/\/[^/\s]+)?\/portal\/estimate\/([A-Za-z0-9_-]{43})$/.exec(text)?.[1]??"";}
export function ReconCommunicationsPanel({repairOrderId}:{repairOrderId:string}) {
  const [model,setModel]=useState<Model|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[confirm,setConfirm]=useState<{repairOrderId:string;channel:"SMS"|"EMAIL";recipientMasked:string;recipientProof:string;canary:boolean;event:{id:string;kind:string;label:string}}|null>(null),[approvalToken,setApprovalToken]=useState("");
  const endpoint=`/api/recon-communications?repairOrderId=${encodeURIComponent(repairOrderId)}`;
  const refresh=useCallback(async(signal?:AbortSignal)=>{
    try {const response=await fetch(endpoint,{signal,cache:"no-store"});const body=await response.json();if(!response.ok)throw new Error(body.error??"Communication history unavailable.");if(!signal?.aborted)setModel(body);}catch(error){if(!signal?.aborted)setNotice(error instanceof Error?error.message:"Communication history unavailable.");}
  },[endpoint]);
  useEffect(()=>{const controller=new AbortController();const timer=setTimeout(()=>void refresh(controller.signal),0);return ()=>{clearTimeout(timer);controller.abort();};},[refresh]);
  async function simulate(channel:"SMS"|"EMAIL",event:{id:string;kind:string}) {
    setBusy(true);setNotice("");
    try {const response=await fetch("/api/recon-communications",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({channel,repairOrderId,eventId:event.id,kind:event.kind})});const result=await response.json();if(!response.ok)throw new Error(result.error??"Simulation could not be recorded.");setNotice(result.record.stateReason);await refresh();}catch(error){setNotice(error instanceof Error?error.message:"Simulation could not be recorded.");}finally{setBusy(false);}
  }
  async function publish(){
    if(!confirm||confirm.repairOrderId!==repairOrderId)return;setBusy(true);setNotice("");
    try{const response=await fetch("/api/recon-communications/publish",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({channel:confirm.channel,repairOrderId,eventId:confirm.event.id,kind:confirm.event.kind,recipientProof:confirm.recipientProof,...(confirm.event.kind==="ESTIMATE_APPROVAL"?{approvalToken:approvalProof(approvalToken)}: {})})});const result=await response.json();if(!response.ok)throw new Error(result.error??"Delivery could not be completed.");setNotice(result.record.stateReason);setConfirm(null);setApprovalToken("");await refresh();}catch(error){setNotice(error instanceof Error?error.message:"Delivery could not be completed.");}finally{setBusy(false);}
  }
  return <section className="panel-card page-stack" aria-label="Recon customer communications">
    <div><h2>Customer communications</h2><p>Channel controls are independent. A dry run never sends a message.</p></div>
    {notice&&<p role="status">{notice}</p>}
    {!model||model.repairOrderId!==repairOrderId?<p>Communication history not loaded.</p>:<>
      <div className="page-stack">{model.channels.map(channel=><div key={channel.channel}><strong>{channel.channel} · {channel.mode}</strong>{channel.mode==="LIVE"&&!channel.canPublish&&<p>{model.liveBlocker}</p>}{!channel.events.length?<p>No current eligible repair event.</p>:channel.events.map(event=><div key={event.id} className="button-row"><span>{event.label}</span>{model.canQueue&&channel.mode==="DRY_RUN"&&<button className="button button-secondary" disabled={busy} onClick={()=>void simulate(channel.channel,event)} type="button">Simulate {channel.channel}</button>}{model.canQueue&&channel.mode==="LIVE"&&channel.canPublish&&channel.recipientProof&&<button type="button" className="button button-secondary" disabled={busy} onClick={()=>{setConfirm({repairOrderId,channel:channel.channel,recipientMasked:channel.recipientMasked,recipientProof:channel.recipientProof!,canary:channel.canary,event});setApprovalToken("");}}>Review &amp; send {channel.channel}</button>}</div>)}</div>)}</div>
      {confirm?.repairOrderId===repairOrderId&&<div className="notice" role="group" aria-label="Confirm customer delivery"><strong>{confirm.event.label} via {confirm.channel}</strong><p>{confirm.canary?"Authorized canary only. ":""}Destination: {confirm.recipientMasked}. Consent and event will be checked again.</p>{confirm.event.kind==="ESTIMATE_APPROVAL"&&<label>Original one-time approval link<input type="password" value={approvalToken} autoComplete="off" onChange={event=>setApprovalToken(event.target.value)} /></label>}<div className="button-row"><button type="button" className="button button-primary" disabled={busy||(confirm.event.kind==="ESTIMATE_APPROVAL"&&!approvalProof(approvalToken))} onClick={()=>void publish()}>Confirm send</button><button type="button" className="button button-secondary" disabled={busy} onClick={()=>{setConfirm(null);setApprovalToken("");}}>Cancel</button></div></div>}
      <details><summary>Delivery history ({model.history.length})</summary>{model.history.length?<ul>{model.history.map(row=><li key={row.id}>{row.channel} · {row.eventKind.replaceAll("_"," ")} · {row.state} · {row.recipientMasked} · {new Date(row.createdAt).toLocaleString()}<div>{row.stateReason}{row.notBeforeAt&&" Retry after "+new Date(row.notBeforeAt).toLocaleString()}{row.state==="DELIVERED"&&" · Evidence: Recon record "+row.id}</div></li>)}</ul>:<p>No recorded communication.</p>}</details>
    </>}
    <button className="button button-secondary" disabled={busy} type="button" onClick={()=>void refresh()}>Refresh</button>
  </section>;
}

type Unmatched = {id:string;senderMasked:string;receivedAt:string;keyword:string|null;body:string;state:string};
export function ReconUnmatchedMessagesPanel(){
  const [messages,setMessages]=useState<Unmatched[]|null>(null),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false);
  async function open(){setBusy(true);setNotice("");try{const response=await fetch("/api/recon-communications/unmatched",{cache:"no-store"});const result=await response.json();if(!response.ok)throw new Error(result.error);setMessages(result.messages);}catch(error){setNotice(error instanceof Error?error.message:"Unmatched messages unavailable.");}finally{setBusy(false);}}
  return <section className="panel-card page-stack" aria-label="Unmatched messages"><h2>Unmatched messages</h2><button type="button" className="button button-secondary" disabled={busy} onClick={()=>void open()}>{messages?"Refresh messages":"Review unmatched messages"}</button>{notice&&<p role="status">{notice}</p>}{messages&&(!messages.length?<p>No unmatched messages.</p>:<ul>{messages.map(message=><li key={message.id}><strong>{message.senderMasked} · {message.keyword??"Unmatched"}</strong><div>{new Date(message.receivedAt).toLocaleString()}</div><p>{message.body}</p></li>)}</ul>)}</section>;
}
