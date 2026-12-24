import Link from "next/link";
import { randomUUID } from "node:crypto";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getActualCostReview } from "@/server/diagnostics/repair-actual-cost";
import { costCategories,readStoredActualCosts } from "@/server/diagnostics/repair-actual-cost-domain";
import { ActualCostForm } from "@/features/diagnostics/actual-cost-form";
import styles from "@/features/diagnostics/repair-effectiveness-view.module.css";
import cost from "@/features/diagnostics/repair-cost-view.module.css";
import { recordActualCost } from "./actions";

const money=(v:number|null)=>v===null?"Not verified":new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(v/100);
const date=(v:Date)=>new Intl.DateTimeFormat("en-US",{dateStyle:"medium",timeStyle:"short",timeZone:"America/Chicago"}).format(v);
export default async function ActualCostPage({params,searchParams}:{params:Promise<{repairOrderId:string}>;searchParams:Promise<{saved?:string}>}){
  const {repairOrderId}=await params,user=await requireCurrentUser(),query=await searchParams;
  const model=await getActualCostReview(user,repairOrderId).catch(()=>null);
  if(!model)return <main className={styles.workspace}><h1>Actual repair cost</h1><p>Repair order unavailable or management access required.</p><Link href="/diagnostics/repair-cost">Back to repair costs</Link></main>;
  const {row,history,canWrite}=model,latest=history[0],verified=row.actual.status==="VERIFIED"?row.actual.review:null;
  return <main className={styles.workspace}>
    <header className={styles.header}><div><h1>Actual repair cost</h1><p>{row.number} · {row.vehicle}</p></div><nav><Link href={`/diagnostics/repair-cost?origin=${row.origin}`}>Back to repair costs</Link><Link href={`/vehicles/repair-workbench?repairOrderId=${encodeURIComponent(row.id)}`}>Repair order</Link></nav></header>
    {query.saved==="1"&&verified&&<p role="status" className={cost.verified}>Cost review saved · Revision {verified.version}</p>}
    <div className={styles.metrics}><div><span>Recorded parts</span><strong>{money(row.parts)}</strong></div><div><span>Clocked labor</span><strong>{row.minutes===null?"Not verified":(row.minutes/60).toFixed(2)+" h"}</strong></div>{row.origin==="CUSTOMER_REPAIR"&&<div><span>Verified net sales</span><strong>{money(row.net)}</strong></div>}<div><span>Reviewed direct cost</span><strong>{money(verified?.totalCents??null)}</strong></div>{row.origin==="CUSTOMER_REPAIR"&&<div><span>Direct contribution</span><strong>{money(verified?.contribution??null)}</strong><small>{verified?.margin!=null?(verified.margin*100).toFixed(1)+"% margin · before overhead":"Before overhead"}</small></div>}</div>
    {row.actual.status==="STALE"&&<p role="alert" className={cost.exception}>Closing evidence changed. Reconcile costs again; the previous review is excluded from totals.</p>}
    {!row.basisFingerprint?<p role="alert">Verified closing package required before recording actual costs.</p>:canWrite?<section className={styles.panel}><h2>{latest?"Revise verified costs":"Reconcile direct costs"}</h2><ActualCostForm key={row.basisFingerprint+":"+(latest?.version??0)} action={recordActualCost.bind(null,row.id)} requestId={randomUUID()} basisFingerprint={row.basisFingerprint} version={latest?.version??0} prior={verified?.costs??null}/></section>:<p>Financial approval permission required to save costs.</p>}
    <section className={styles.panel}><h2>Review history</h2>{history.length===20&&<p className={styles.note}>Latest 20 revisions shown.</p>}{history.length?<div className={styles.tableWrap}><table><thead><tr><th>Revision</th><th>Reviewed</th><th>Direct cost</th><th>Status</th></tr></thead><tbody>{history.map(item=><tr key={item.id}><td>{item.version}</td><td>{date(item.createdAt)}<small>{item.author.name}</small></td><td>{money(item.totalCents)}<details><summary>Evidence</summary>{(()=>{const c=readStoredActualCosts(item.costs);return c?<div className={cost.reviewHistory}>{[...costCategories,["warranty","Warranty subset"],["partsBudget","Parts budget"]] .map(([key,label])=>{const part=c[key as keyof Omit<typeof c,"attested">];return part?<p key={key}>{label}: {money(part.cents)} · {part.reference}</p>:null;})}</div>:<p>Invalid stored evidence</p>;})()}</details></td><td>{verified?.id===item.id?"Current":item.id===latest?.id?"Requires review":"Superseded"}</td></tr>)}</tbody></table></div>:<p>No reconciled costs yet.</p>}</section>
    <details className={styles.panel}><summary>Cost policy</summary><p>Record actual amounts allocated to this repair order from payroll, procurement and expense evidence, net of confirmed discounts or returns. Warranty is a subset of these expenses, not an additional expense. Do not include sales tax collected, overhead, or subsequent comeback repair costs. This review does not post or change an invoice, payroll or inventory ledger.</p></details>
  </main>;
}
