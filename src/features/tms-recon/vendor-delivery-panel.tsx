"use client";

import {useRef,useState} from "react";
import {useRouter} from "next/navigation";
import type {readVendorDelivery} from "@/server/tms-recon/vendor-work-details";
import styles from "./production-workspaces.module.css";

type Delivery=Awaited<ReturnType<typeof readVendorDelivery>>;
export function VendorDeliveryPanel({delivery,orderId,workId}:{delivery:Delivery;orderId:string;workId:string}){
  const router=useRouter(), [choice,setChoice]=useState(""),[qty,setQty]=useState("1"),[receiver,setReceiver]=useState(""),[reference,setReference]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[uncertain,setUncertain]=useState(false);
  const pending=useRef<Record<string,unknown>|null>(null);
  const candidate=delivery.candidates.find(item=>item.receiptId+":"+item.lineIndex===choice);
  async function save(){
    if(busy)return;
    if(!pending.current){
      if(!candidate||!Number.isInteger(Number(qty))||Number(qty)<1||Number(qty)>candidate.maxQuantity||!receiver.trim()||!reference.trim())return;
      pending.current={action:"RECORD_RECEIVED_PART_OUTCOME",outcome:"VENDOR_DELIVERY",repairOrderId:orderId,vendorWorkId:workId,receiptId:candidate.receiptId,lineIndex:candidate.lineIndex,quantity:Number(qty),receiver:receiver.trim(),deliveryReference:reference.trim(),occurredAt:new Date().toISOString(),idempotencyKey:crypto.randomUUID()};
    }
    setBusy(true);setError("");
    try{
      const response=await fetch("/api/service-close-parts",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(pending.current)});
      if(!response.ok){const result=await response.json(); if(response.status<500){pending.current=null;setUncertain(false);}else setUncertain(true);setError(result.error||"Delivery could not be saved.");return;}
      pending.current=null;setUncertain(false);setChoice("");setQty("1");setReceiver("");setReference("");router.refresh();
    }catch{setUncertain(true);setError("Could not confirm delivery was saved. Retry the same delivery to avoid duplicate stock movement.");}
    finally{setBusy(false);}
  }
  return <section className={styles.vendorSummary} aria-label="Dealer parts deliveries"><h2>Dealer parts deliveries</h2>
    {delivery.legacy&&<p role="alert">Historical unlinked deliveries require stock reconciliation before release. Do not record them again.</p>}
    {delivery.ambiguity&&<p role="status">Multiple or inactive vendor visits. Review the correct vendor work before recording delivery.</p>}
    <p>Compare these demand quantities with the approved vendor parts list. Only receipt-linked actual deliveries count toward release.</p>
    {delivery.requirements.length?<ul>{delivery.requirements.map(item=><li key={item.id}>{item.part}: <strong>{item.delivered} / {item.required} delivered {item.status==="CANCELLED"?"(cancelled)":""}</strong></li>)}</ul>:<p>No active vendor parts demand recorded. Add the approved part requirements in Parts Operations and receive them before delivery.</p>}
    {delivery.events.length>0&&<details><summary>Delivery history ({delivery.events.length})</summary><ul>{delivery.events.map(item=><li key={item.id}>{item.part} × {item.quantity} · {new Date(item.occurredAt).toLocaleString("en-US",{timeZone:"America/Chicago"})} CT · {item.receiver} · {item.reference}</li>)}</ul></details>}
    {delivery.ready&&<p role="status"><strong>Recorded demand quantities delivered.</strong> Verify the approved list before releasing vendor repair.</p>}
    {delivery.canDeliver&&<form className={styles.filters} onSubmit={event=>{event.preventDefault();void save();}}>
      <label>Received part<select required disabled={busy||uncertain} value={choice} onChange={event=>{setChoice(event.target.value);setQty("1");}}><option value="">Choose received part</option>{delivery.candidates.map(item=><option key={item.receiptId+":"+item.lineIndex} value={item.receiptId+":"+item.lineIndex}>{item.part} · PO {item.po} · {item.maxQuantity} available</option>)}</select></label>
      <label>Delivered quantity<input type="number" required min={1} max={candidate?.maxQuantity??1} value={qty} disabled={busy||uncertain} onChange={event=>setQty(event.target.value)}/></label>
      <label>Confirmed received by<input required maxLength={200} value={receiver} disabled={busy||uncertain} onChange={event=>setReceiver(event.target.value)}/></label>
      <label>Delivery evidence reference<input required maxLength={300} value={reference} disabled={busy||uncertain} onChange={event=>setReference(event.target.value)}/></label>
      <button className={styles.button} type="submit" disabled={busy||(!uncertain&&(!candidate||!receiver.trim()||!reference.trim()||Number(qty)<1||Number(qty)>candidate.maxQuantity))}>{busy?"Saving…":uncertain?"Retry same delivery":"Record actual delivery"}</button>
    </form>}
    {delivery.canDeliver&&!delivery.candidates.length&&!delivery.ready&&<p>No eligible received stock is available. Check purchasing, receiving discrepancies and reservations.</p>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
