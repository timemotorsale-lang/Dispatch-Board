"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import compactStyles from "./planned-outside-vendor.module.css";

type Work = {
  id: string; vendorName: string; scope: string; status: string; approvalStatus: string;
  sentAt: Date | string | null; sentFrom: string; directFromSource: boolean;
  expectedReturnAt: Date | string | null; currentLocation: string; keysCustodian: string;
  estimateAmountCents: number | null; approvedAmountCents: number | null;
  supplementalAmountCents: number | null; transportMethod: string | null;
  nextFollowUpAt: Date | string | null; plannedPartsList?:string|null; plannedPartsRequired?:boolean|null;
};

const steps = ["Plan & transport", "Vendor inspection / scope & estimate", "Manager approval", "Parts delivered / repair", "Return & dealership QC"];
const asIso = (value: Date | string | null) => value ? new Date(value).toISOString() : null;

export function PlannedOutsideVendor({ orderId, work, canApprove, partsHref, receivedPartsReady, compact=false }: { orderId: string; work: Work; canApprove: boolean; partsHref: string; receivedPartsReady?:boolean; compact?:boolean }) {
  const router = useRouter();
  const [scope, setScope] = useState(work.scope);
  const [estimate, setEstimate] = useState(work.estimateAmountCents == null ? "" : String(work.estimateAmountCents / 100));
  const [approval, setApproval] = useState(work.approvedAmountCents == null ? estimate : String(work.approvedAmountCents / 100));
  const [notes, setNotes] = useState("");
  const [partsRequired,setPartsRequired]=useState(work.plannedPartsRequired==null?"":work.plannedPartsRequired?"yes":"no");
  const [partsList,setPartsList]=useState(work.plannedPartsList??"");
  const [evidence, setEvidence] = useState("");
  const [time, setTime] = useState(() => {const date=new Date();return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19);});
  const [timeEdited,setTimeEdited]=useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = work.status === "SCHEDULED" ? 0 : work.status === "ESTIMATE_NEEDED" ? 1 : ["APPROVAL_NEEDED","SUPPLEMENT_NEEDED"].includes(work.status) ? 2 : ["WAITING_PARTS","AT_VENDOR"].includes(work.status) ? 3 : 4;
  const money = (value: string) => value.trim() && Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.round(Number(value) * 100) : null;
  async function save(status: string, summary: string, nextAction: string, decision = work.approvalStatus, qcOutcome?: "PASS"|"FAIL") {
    setBusy(true);setError("");
    try {
      const res = await fetch(`/api/repair-orders/${encodeURIComponent(orderId)}/vendor-work`, {
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
          action:"UPDATE",vendorWorkId:work.id,status,approvalStatus:decision,qcOutcome,plannedPartsRequired:partsRequired===""?null:partsRequired==="yes",plannedPartsList:partsList,
          estimateAmountCents:current===1?money(estimate):work.estimateAmountCents,
          approvedAmountCents:decision==="DECLINED"||decision==="PENDING"?null:current===2?money(approval):work.approvedAmountCents,
          supplementalAmountCents:work.supplementalAmountCents,
          currentLocation:work.currentLocation,directFromSource:work.directFromSource,scope,sentFrom:work.sentFrom,
          expectedReturnAt:asIso(work.expectedReturnAt),nextFollowUpAt:asIso(work.nextFollowUpAt),
          lastUpdateSummary:summary,customerVisibleSummary:summary,nextAction,internalNotes:notes,
          evidence:evidence.trim()?[evidence.trim()]:[],keysCustodian:work.keysCustodian,transportMethod:work.transportMethod,
          occurredAt:timeEdited?new Date(time).toISOString():new Date().toISOString(),reason:"Record verified planned outside vendor workflow progress.",idempotencyKey:crypto.randomUUID()
        })
      });
      const result = await res.json().catch(()=>({}));
      if(!res.ok) throw new Error(result.error ?? "Could not save vendor progress.");
      setTimeEdited(false);
      setTime(()=>{const date=new Date();return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19);});
      setNotes("");setEvidence("");
      router.refresh();
    } catch(failure) {setError(failure instanceof Error?failure.message:"Could not save vendor progress.");}
    finally{setBusy(false);}
  }
  return <section className={compact?compactStyles.workflow:"panel-card"} aria-label="Outside vendor workflow">
    {compact?<h2>Record vendor progress</h2>:<>
    <h2>{work.vendorName}</h2>
    <p><strong>Requested concern:</strong> {work.scope}</p>
    <p>{work.sentAt ? "Vendor receipt recorded" : "Planned only · vendor receipt not recorded"}</p>
    </>}
    <ol>{steps.map((label,index)=><li key={label} data-current={index===current} aria-current={index===current?"step":undefined}><strong>{index===current?"Current: ":index<current?"Recorded: ":"Upcoming: "}</strong>{label}</li>)}</ol>
    <div className={compact?compactStyles.fields:compactStyles.legacy}><label>Actual event time (defaults to time of saving) <input type="datetime-local" step="1" value={time} onChange={event=>{setTime(event.target.value);setTimeEdited(true);}}/></label>
    {current===1&&<><label>Inspected repair scope <textarea value={scope} onChange={event=>setScope(event.target.value)}/></label><label>Vendor estimate (USD) <input type="number" min="0" step="0.01" value={estimate} onChange={event=>setEstimate(event.target.value)}/></label><label>Dealer-supplied parts needed? <select value={partsRequired} onChange={event=>setPartsRequired(event.target.value)}><option value="">Select</option><option value="yes">Yes</option><option value="no">No</option></select></label>{partsRequired==="yes"&&<label>Required parts list <textarea value={partsList} onChange={event=>setPartsList(event.target.value)}/></label>}</>}
    {current>1&&work.plannedPartsRequired&&<p><strong>Required parts:</strong> {work.plannedPartsList}</p>}
    {current===2&&<><p>Review estimate: {work.estimateAmountCents==null?"Not recorded":`$${(work.estimateAmountCents/100).toFixed(2)}`}</p><label>Approved amount (USD) <input type="number" min="0" step="0.01" value={approval} onChange={event=>setApproval(event.target.value)}/></label></>}
    <label>{current===1?"Inspection findings":current===2?"Approval notes":current===4?"Return / QC findings":"Progress notes"} <textarea value={notes} onChange={event=>setNotes(event.target.value)}/></label>
    <label>{current===0?"Vendor receipt / delivery confirmation reference":work.status==="WAITING_PARTS"?"Parts delivery evidence":"Evidence reference (optional)"} <input value={evidence} onChange={event=>setEvidence(event.target.value)}/></label>
    </div>{error&&<p role="alert">{error}</p>}
    <div className={compact?compactStyles.actions:compactStyles.legacy}>{current===0&&<button disabled={busy||!evidence.trim()} type="button" onClick={()=>void save("ESTIMATE_NEEDED","Vendor confirmed actual vehicle receipt.","Record vendor inspection findings, estimate, and parts list.")}>Confirm actual vendor receipt</button>}
    {current===1&&<button disabled={busy||money(estimate)===null||!notes.trim()||!scope.trim()||!partsRequired||partsRequired==="yes"&&!partsList.trim()} type="button" onClick={()=>void save("APPROVAL_NEEDED","Vendor inspection and estimate recorded.","Manager to review the exact scope, amount and parts needs.","PENDING")}>Save vendor findings &amp; estimate</button>}
    {current===2&&!canApprove&&<p>Manager approval required before releasing this outside repair.</p>}
    {current===2&&canApprove&&<>
      <button disabled={busy||money(approval)===null||work.plannedPartsRequired!==true} type="button" onClick={()=>void save("WAITING_PARTS","Manager approved vendor repair; dealer-supplied parts pending.","Order and deliver the required parts before repairs.","APPROVED")}>Approve · wait for parts</button>
      <button disabled={busy||money(approval)===null||work.plannedPartsRequired!==false} type="button" onClick={()=>void save("AT_VENDOR","Manager approved vendor repair; no dealer-supplied parts pending.","Vendor may start the approved repairs.","APPROVED")}>Approve · release repair</button>
      <button disabled={busy||!notes.trim()} type="button" onClick={()=>void save("APPROVAL_NEEDED","Manager declined the outside repair estimate.","Request a corrected estimate before proceeding.","DECLINED")}>Decline estimate</button>
      <button disabled={busy} type="button" onClick={()=>void save("ESTIMATE_NEEDED","Vendor estimate revision requested.","Record the corrected scope and estimate.","PENDING")}>Request estimate revision</button>
    </>}
    {work.status==="WAITING_PARTS"&&<><Link href={partsHref}>Open Parts Operations</Link><Link href={"/recon-board/vendors?work="+encodeURIComponent(work.id)}>Record actual vendor deliveries</Link><button disabled={busy||!evidence.trim()||receivedPartsReady===false} type="button" onClick={()=>void save("AT_VENDOR","Required parts delivered to vendor.","Vendor may start the approved repair.")}>Confirm approved list delivered &amp; resume repair</button></>}
    {work.status==="AT_VENDOR"&&<button disabled={busy} type="button" onClick={()=>void save("READY_FOR_PICKUP","Vendor reports approved repair complete.","Arrange return transportation.")}>Repairs complete · arrange pickup</button>}
    {work.status==="READY_FOR_PICKUP"&&<button disabled={busy} type="button" onClick={()=>void save("RETURN_TRANSPORT","Return transportation started.","Confirm actual dealership receipt.")}>Record return transport</button>}
    {work.status==="RETURN_TRANSPORT"&&<button disabled={busy||!evidence.trim()} type="button" onClick={()=>void save("RETURNED","Vehicle physically returned to dealership.","Record dealership quality control.")}>Confirm vehicle returned</button>}
    {work.status==="RETURNED"&&<button disabled={busy} type="button" onClick={()=>void save("QC_REQUIRED","Dealership quality review initiated.","Document QC result before completion.")}>Start dealership QC</button>}
    {work.status==="QC_REQUIRED"&&<><button disabled={busy||!notes.trim()} type="button" onClick={()=>void save("COMPLETED","Dealership QC passed; outside repair complete.","Continue inventory handoff.",work.approvalStatus,"PASS")}>Record passed QC &amp; complete</button><button disabled={busy||!notes.trim()} type="button" onClick={()=>void save("QC_REQUIRED","Dealership QC failed; repair remains incomplete.","Plan remaining corrective repair on this RO.",work.approvalStatus,"FAIL")}>Record failed QC</button></>}
    </div>
  </section>;
}
