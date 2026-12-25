import Link from "next/link";
import { redirect } from "next/navigation";
import { ComebackWorkspace } from "@/features/inventory/shop-completion-workspaces";
import { requireCurrentUser } from "@/server/auth/current-user";
import { findRepairComebackOrder, getRepairComebackWorkspace } from "@/server/shop-completion/service";

export default async function ComebacksPage({searchParams}:{searchParams:Promise<{repairOrderId?:string|string[];order?:string|string[]}>}){
  const user=await requireCurrentUser(),params=await searchParams;
  const id=typeof params.repairOrderId==="string"?params.repairOrderId:undefined;
  const number=typeof params.order==="string"?params.order.trim():"";
  if(number){
    const found=await findRepairComebackOrder(user,number).catch(()=>null);
    if(found)redirect(`/vehicles/comebacks?repairOrderId=${encodeURIComponent(found.id)}`);
  }
  const result=await getRepairComebackWorkspace(user,id).then(initial=>({initial})).catch(()=>({failed:true as const}));
  if("failed" in result)return <section><h1>Comeback register</h1><p>Comeback records unavailable for this repair order.</p><Link href="/diagnostics">Return to Diagnostics</Link></section>;
  return <><form className="panel-card form-actions" action="/vehicles/comebacks" method="get"><label>Find original repair order <input name="order" placeholder="Exact RO number" defaultValue={number} required maxLength={100}/></label><button className="button button-primary" type="submit">Find</button>{id&&<Link href="/vehicles/comebacks">All comeback cases</Link>}</form>{number&&<p role="status">No accessible repair order found for that number.</p>}<ComebackWorkspace key={id??"all"} initial={JSON.parse(JSON.stringify(result.initial))} repairOrderId={id}/></>;
}
