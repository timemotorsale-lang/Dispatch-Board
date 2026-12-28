"use client";

import {useRef,useState} from "react";
import {useRouter} from "next/navigation";
import type {readVendorDelivery} from "@/server/tms-recon/vendor-work-details";
import styles from "./production-workspaces.module.css";

type Delivery=Awaited<ReturnType<typeof readVendorDelivery>>;
export function VendorDeliveryPanel({delivery,orderId,workId}:{delivery:Delivery;orderId:string;workId:string}){
  const router=useRouter(), [choice,setChoice]=useState(""),[qty,setQty]=useState("1"),[receiver,setReceiver]=useState(""),[reference,setReference]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[uncertain,setUncertain]=useState(false);
  const pending=useRef<Record<string,unknown>|null>(null);
  const [confirmed,setConfirmed]=useState(false);
  const [actualReceipt,setActualReceipt]=useState("");
  const [method,setMethod]=useState<"STOCK"|"DIRECT">("STOCK");
  const stockCandidate=delivery.candidates.find(item=>item.receiptId+":"+item.lineIndex===choice);
  const directCandidate=delivery.directCandidates.find(item=>item.purchaseOrderId===choice);
  const candidate=method==="STOCK"?stockCandidate:directCandidate;
  async function save(){
    if(busy)return;
    if(!pending.current){
      if(!candidate||!Number.isInteger(Number(qty))||Number(qty)<1||Number(qty)>candidate.maxQuantity||!receiver.trim()||!reference.trim())return;
      const common={repairOrderId:orderId,vendorWorkId:workId,quantity:Number(qty),receiver:receiver.trim(),deliveryReference:reference.trim(),idempotencyKey:crypto.randomUUID()};
      if(method==="DIRECT"&&directCandidate&&confirmed)pending.current={...common,confirmedUndamagedAtOrderedCost:true,action:"RECEIVE_DIRECT_VENDOR_PART",purchaseOrderId:directCandidate.purchaseOrderId,partId:directCandidate.partId,receivedAt:actualReceipt?new Date(actualReceipt).toISOString():new Date().toISOString()};
      else if(method==="STOCK"&&stockCandidate)pending.current={...common,action:"RECORD_RECEIVED_PART_OUTCOME",outcome:"VENDOR_DELIVERY",receiptId:stockCandidate.receiptId,lineIndex:stockCandidate.lineIndex,occurredAt:new Date().toISOString()};
      else return;
    }
    setBusy(true);setError("");
    try{
      const response=await fetch("/api/service-close-parts",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(pending.current)});
      if(!response.ok){const result=await response.json(); if(response.status<500){pending.current=null;setUncertain(false);}else setUncertain(true);setError(result.error||"Delivery could not be saved.");return;}
      pending.current=null;setUncertain(false);setChoice("");setQty("1");setConfirmed(false);setActualReceipt("");setReceiver("");setReference("");router.refresh();
    }catch{setUncertain(true);setError("Could not confirm delivery was saved. Retry the same delivery to avoid duplicate stock movement.");}
    finally{setBusy(false);}
  }
  return <section className={styles.vendorSummary} aria-label="Dealer parts deliveries"><h2>Dealer parts deliveries</h2>
    {delivery.legacy&&<p role="alert">Historical unlinked deliveries require stock reconciliation before release. Do not record them again.</p>}
    {delivery.canReconcile&&delivery.legacyItems.map(item=><LegacyReconcileForm key={item.id} item={item} requirements={delivery.requirements} orderId={orderId} workId={workId}/>)}
    {delivery.legacyTruncated&&<p>Additional historical records remain unresolved. Reopen after completing this batch.</p>}
    {delivery.ambiguity&&<p role="status">Multiple or inactive vendor visits. Review the correct vendor work before recording delivery.</p>}
    <p>Compare these demand quantities with the approved vendor parts list. Actual deliveries linked to purchase receipts count toward release; direct supplier receiving does not add dealership stock.</p>
    {delivery.requirements.length?<ul>{delivery.requirements.map(item=><li key={item.id}>{item.part}: <strong>{item.delivered} / {item.required} delivered {item.status==="CANCELLED"?"(cancelled)":""}</strong></li>)}</ul>:<p>No active vendor parts demand recorded. Add approved part requirements and issue a purchase order in Parts Operations.</p>}
    {delivery.events.length>0&&<details><summary>Delivery history ({delivery.events.length})</summary><ul>{delivery.events.map(item=><li key={item.id}>{item.part} × {item.quantity} · {new Date(item.occurredAt).toLocaleString("en-US",{timeZone:"America/Chicago"})} CT · {item.receiver} · {item.reference}</li>)}</ul></details>}
    {delivery.ready&&<p role="status"><strong>Recorded demand quantities delivered.</strong> Verify the approved list before releasing vendor repair.</p>}
    {delivery.canDeliver&&<form className={styles.filters} onSubmit={event=>{event.preventDefault();void save();}}>
      <label>Delivery route<select disabled={busy||uncertain} value={method} onChange={e=>{setMethod(e.target.value as "STOCK"|"DIRECT");setChoice("");setQty("1");}}><option value="STOCK">From dealership receiving</option><option value="DIRECT">Supplier directly to outside vendor</option></select></label>
      {method==="DIRECT"?<label>Issued purchase order<select required disabled={busy||uncertain} value={choice} onChange={event=>{setChoice(event.target.value);setQty("1");}}><option value="">Choose purchase order</option>{delivery.directCandidates.map(item=><option key={item.purchaseOrderId} value={item.purchaseOrderId}>{item.part} · PO {item.po} · {item.supplier} · {item.maxQuantity} remaining</option>)}</select></label>:<label>Received part<select required disabled={busy||uncertain} value={choice} onChange={event=>{setChoice(event.target.value);setQty("1");}}><option value="">Choose received part</option>{delivery.candidates.map(item=><option key={item.receiptId+":"+item.lineIndex} value={item.receiptId+":"+item.lineIndex}>{item.part} · PO {item.po} · {item.maxQuantity} available</option>)}</select></label>}
      <label>Delivered quantity<input type="number" required min={1} max={candidate?.maxQuantity??1} value={qty} disabled={busy||uncertain} onChange={event=>setQty(event.target.value)}/></label>
      <label>Confirmed received by<input required maxLength={200} value={receiver} disabled={busy||uncertain} onChange={event=>setReceiver(event.target.value)}/></label>
      <label>Delivery evidence reference<input required maxLength={method==="DIRECT"?200:300} value={reference} disabled={busy||uncertain} onChange={event=>setReference(event.target.value)}/></label>
      {method==="DIRECT"&&<label>Actual receipt time (local, if earlier than now)<input type="datetime-local" value={actualReceipt} disabled={busy||uncertain} onChange={e=>setActualReceipt(e.target.value)}/></label>}
      {method==="DIRECT"&&<label><input type="checkbox" required checked={confirmed} disabled={busy||uncertain} onChange={e=>setConfirmed(e.target.checked)}/> Confirm received undamaged units at ordered cost (report variances before saving)</label>}
      <button className={styles.button} type="submit" disabled={busy||(!uncertain&&(!candidate||(method==="DIRECT"&&!confirmed)||!receiver.trim()||!reference.trim()||Number(qty)<1||Number(qty)>candidate.maxQuantity))}>{busy?"Saving…":uncertain?"Retry same delivery":"Record actual delivery"}</button>
    </form>}
    {delivery.canDeliver&&!delivery.candidates.length&&!delivery.directCandidates.length&&!delivery.ready&&<p>No eligible received stock or issued supplier purchase order is available. Check purchasing, discrepancies and reservations.</p>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}

function LegacyReconcileForm({item,requirements,orderId,workId}:{item:Delivery["legacyItems"][number];requirements:Delivery["requirements"];orderId:string;workId:string}){
 const router=useRouter(),[demand,setDemand]=useState(""),[count,setCount]=useState(""),[receiver,setReceiver]=useState(""),[reference,setReference]=useState(""),[reason,setReason]=useState(""),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[uncertain,setUncertain]=useState(false);
 const request=useRef<Record<string,unknown>|null>(null);
 const candidates=requirements.filter(x=>x.partId===item.partId&&x.status!=="CANCELLED"&&x.required-x.delivered>=item.quantity);
 async function save(){if(busy)return;if(!request.current){if(!confirmed||!demand||!count||!receiver.trim()||!reference.trim()||!reason.trim())return;request.current={action:"RECONCILE_VENDOR_LEGACY_DELIVERY",repairOrderId:orderId,vendorWorkId:workId,legacyEventId:item.id,demandId:demand,cycleCountLineId:count,receiver:receiver.trim(),deliveryReference:reference.trim(),reason:reason.trim(),confirmed:true,idempotencyKey:crypto.randomUUID()};}setBusy(true);setMessage("");try{const response=await fetch("/api/service-close-parts",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(request.current)});if(!response.ok){const result=await response.json();setMessage(result.error||"Reconciliation was not saved.");if(response.status<500){request.current=null;setUncertain(false);}else setUncertain(true);return;}request.current=null;setUncertain(false);setMessage("Historical delivery reconciled; refreshing evidence.");router.refresh();}catch{setUncertain(true);setMessage("Save could not be confirmed. Retry same reconciliation.");}finally{setBusy(false);}}
 return <details><summary>Reconcile {item.part} × {item.quantity} · {new Date(item.occurredAt).toLocaleDateString()}</summary><p>Original delivery remains unchanged. Stock location: {item.stockLocation}. {item.reason}</p>{!item.cycleCounts.length?<p>Complete an independently reviewed and posted physical stock count in Parts Operations before linking this delivery.</p>:!candidates.length?<p>No matching outstanding demand. Review the approved parts list.</p>:<form className={styles.filters} onSubmit={e=>{e.preventDefault();void save();}}>
 <label>Matching part demand<select required disabled={busy||uncertain} value={demand} onChange={e=>setDemand(e.target.value)}><option value="">Select demand</option>{candidates.map(x=><option key={x.id} value={x.id}>{x.part} · {x.required-x.delivered} outstanding</option>)}</select></label>
 <label>Posted physical count<select required disabled={busy||uncertain} value={count} onChange={e=>setCount(e.target.value)}><option value="">Select count evidence</option>{item.cycleCounts.map(x=><option key={x.id} value={x.id}>{x.countNumber} · counted {x.counted} · variance {x.variance}</option>)}</select></label>
 <label>Confirmed vendor receiver<input required maxLength={200} disabled={busy||uncertain} value={receiver} onChange={e=>setReceiver(e.target.value)}/></label><label>Actual delivery evidence<input required maxLength={300} disabled={busy||uncertain} value={reference} onChange={e=>setReference(e.target.value)}/></label><label>Manager reconciliation reason<input required maxLength={500} disabled={busy||uncertain} value={reason} onChange={e=>setReason(e.target.value)}/></label><label><input type="checkbox" required checked={confirmed} disabled={busy||uncertain} onChange={e=>setConfirmed(e.target.checked)}/> Confirm actual historical delivery and independent stock count proof</label><button type="submit" className={styles.button} disabled={busy||(!uncertain&&(!confirmed||!demand||!count||!receiver.trim()||!reference.trim()||!reason.trim()))}>{busy?"Saving…":uncertain?"Retry same reconciliation":"Reconcile historical delivery"}</button></form>}{message&&<p role="status">{message}</p>}</details>;
}