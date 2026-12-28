"use client";
import { useRef,useState,useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import styles from "./production-workspaces.module.css";

export function ReconInvoiceDraftForm({vendorId,workId,workVersion,description}:{vendorId:string;workId:string;workVersion:number;description:string}) {
  const router=useRouter(), key=useRef(crypto.randomUUID());
  const ready=useSyncExternalStore(()=>()=>{},()=>true,()=>false);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState(""),[form,setForm]=useState({number:"",issueDate:"",dueDate:"",description,amount:"",tax:"0",sourceReference:""});
  function change(name:keyof typeof form,value:string){key.current=crypto.randomUUID();setForm(current=>({...current,[name]:value}));setError("");setMessage("");}
  async function save(event:React.FormEvent<HTMLFormElement>){event.preventDefault();if(busy)return;setBusy(true);setError("");setMessage("");try{
    const request={action:"CREATE_RECON_DRAFT",commandKey:key.current,reconWorkId:workId,workVersion,number:form.number,issueDate:form.issueDate,dueDate:form.dueDate,title:form.description.slice(0,300),sourceReference:form.sourceReference,tax:form.tax,lines:[{description:form.description,amount:form.amount}]};
    const response=await fetch(`/api/vendors/${encodeURIComponent(vendorId)}/billing`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(request)});
    const data=await response.json();if(!response.ok)throw new Error(data.error||"Invoice could not be recorded. Retry the same request.");
    setMessage(`Draft ${form.number} saved. It is not payable until manager review and posting.`);setForm({number:"",issueDate:"",dueDate:"",description,amount:"",tax:"0",sourceReference:""});key.current=crypto.randomUUID();router.refresh();
  }catch(e){setError(e instanceof Error?e.message:"Could not save. Your entries remain here.");}finally{setBusy(false);}}
  return <details><summary>Receive actual vendor bill</summary><p>Record an invoice already received for this visit. The vendor, vehicle and RO are linked automatically. Enter the actual billed amount, not the repair estimate. The approved repair subtotal is before tax; enter only separately stated tax documented on the original invoice for manager review.</p><form onSubmit={save} className={styles.filters}>
    <label>Invoice number<input required maxLength={100} value={form.number} disabled={!ready||busy} onChange={e=>change("number",e.target.value)}/></label>
    <label>Invoice date<input type="date" required value={form.issueDate} disabled={!ready||busy} onChange={e=>change("issueDate",e.target.value)}/></label>
    <label>Payment due date<input type="date" required value={form.dueDate} disabled={!ready||busy} onChange={e=>change("dueDate",e.target.value)}/></label>
    <label>Actual billed work<input required maxLength={500} value={form.description} disabled={!ready||busy} onChange={e=>change("description",e.target.value)}/></label>
    <label>Subtotal (USD)<input inputMode="decimal" required value={form.amount} disabled={!ready||busy} onChange={e=>change("amount",e.target.value)}/></label>
    <label>Tax (USD)<input inputMode="decimal" required value={form.tax} disabled={!ready||busy} onChange={e=>change("tax",e.target.value)}/></label>
    <label>Original invoice or document reference<input required maxLength={500} value={form.sourceReference} disabled={!ready||busy} onChange={e=>change("sourceReference",e.target.value)}/></label>
    <button className={styles.button} type="submit" disabled={!ready||busy}>{busy?"Saving draft…":"Save invoice draft"}</button>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
  </form></details>;
}
