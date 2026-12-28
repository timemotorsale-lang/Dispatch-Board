"use client";
import { useActionState, useId, useState } from "react";
import type { ConcernRecord, EstimateItem } from "@/server/tms-recon/ro-concern-domain";
import { saveROConcernAction } from "./ro-concern-actions";
import styles from "./ro-overview.module.css";

type Transfer = {orderId:string;orderNumber:string;estimateId:string;authorizationId:string;key:string;description:string;disposition:string};
type Props = {
  orderId:string;orderVersion:number;registerVersion:number;idempotencyKey:string;
  ownerOptions:{id:string;name:string}[];record?:ConcernRecord;transfer?:Transfer;
  estimate?:{id:string;version:number;items:EstimateItem[]}|null;diagnoses?:{id:string;version:number}[];
};
export function ROConcernForm({orderId,orderVersion,registerVersion,idempotencyKey,ownerOptions,record,transfer,estimate,diagnoses}:Props){
  const [result,action,pending]=useActionState(saveROConcernAction.bind(null,orderId,orderVersion,registerVersion),{ok:false,message:""});
  const prefix=useId();
  const [description,setDescription]=useState("");
  const [owner,setOwner]=useState(record ? ownerOptions.some(x=>x.id===record.ownerId)?record.ownerId:"" : ownerOptions[0]?.id||"");
  const [review,setReview]=useState(record?.reviewDate||"");
  const [note,setNote]=useState(record?.note||"");
  const [workState,setWorkState]=useState(record?.workState||"REPORTED");
  const [diagnosis,setDiagnosis]=useState(record?.diagnosisId||"");
  const [estimateLink,setEstimateLink]=useState(record?.estimateId&&record.lineKey?JSON.stringify([record.estimateId,record.lineKey]):"");
  return <form action={action} className={styles.concernForm}>
    <input type="hidden" name="idempotencyKey" value={idempotencyKey}/>
    <input type="hidden" name="action" value={transfer?"TRANSFER":record?"UPDATE":"ADD"}/>
    <input type="hidden" name="concernId" value={record?.id||""}/>
    {transfer&&<><input type="hidden" name="sourceOrderId" value={transfer.orderId}/><input type="hidden" name="sourceEstimateId" value={transfer.estimateId}/><input type="hidden" name="sourceAuthorizationId" value={transfer.authorizationId}/><input type="hidden" name="sourceLineKey" value={transfer.key}/></>}
    {!record&&!transfer&&<label htmlFor={prefix+"description"} className={styles.whole}>Reported concern<textarea id={prefix+"description"} name="description" value={description} onChange={e=>setDescription(e.target.value)} required maxLength={2000} rows={2}/></label>}
    <label htmlFor={prefix+"owner"}>Accountable owner<select id={prefix+"owner"} name="ownerId" value={owner} onChange={e=>setOwner(e.target.value)} required><option value="">Choose owner</option>{ownerOptions.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
    <label htmlFor={prefix+"review"}>Next review (store date)<input id={prefix+"review"} name="reviewDate" type="date" value={review} onChange={e=>setReview(e.target.value)}/></label>
    {record&&<>
      <label htmlFor={prefix+"work"}>Work tracking<select id={prefix+"work"} name="workState" value={workState} onChange={e=>setWorkState(e.target.value as typeof workState)}><option value="REPORTED">Reported</option><option value="DIAGNOSING">Diagnosing</option></select></label>
      <label htmlFor={prefix+"diagnosis"}>Link diagnosis<select id={prefix+"diagnosis"} name="diagnosisId" value={diagnosis} onChange={e=>setDiagnosis(e.target.value)}><option value="">No linked diagnosis</option>{record.diagnosisId&&!diagnoses?.some(d=>d.id===record.diagnosisId)&&<option value={record.diagnosisId}>Keep previously recorded diagnosis link</option>}{diagnoses?.map(x=><option key={x.id} value={x.id}>Diagnosis v{x.version}</option>)}</select></label>
      <label htmlFor={prefix+"estimate"} className={styles.whole}>Link current estimate labor line<select id={prefix+"estimate"} name="estimateLink" value={estimateLink} onChange={e=>setEstimateLink(e.target.value)}><option value="">No estimate line linked</option>{record.estimateId&&record.lineKey&&(record.estimateId!==estimate?.id||!estimate.items.some(item=>item.key===record.lineKey))&&<option value={JSON.stringify([record.estimateId,record.lineKey])}>Keep previously recorded estimate link</option>}{estimate?.items.map(item=><option key={item.key} value={JSON.stringify([estimate.id,item.key])}>v{estimate.version} · {item.description}</option>)}</select></label>
      {record.estimateId&&record.estimateId!==estimate?.id&&<p className={styles.whole}>The saved link references an earlier estimate; review and select a current line before relying on its disposition.</p>}
    </>}
    <label htmlFor={prefix+"note"} className={styles.whole}>Tracking note (optional)<textarea id={prefix+"note"} name="note" value={note} onChange={e=>setNote(e.target.value)} maxLength={1000} rows={2}/></label>
    <div className={styles.whole}><button type="submit" className="button button-secondary" disabled={pending}>{pending?"Saving…":transfer?"Transfer for review":record?"Save tracking":"Add concern"}</button></div>
    {result.message&&<p className={styles.whole} role={result.ok?"status":"alert"}>{result.message}</p>}
  </form>;
}
