import Link from "next/link";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getRepairCostReport } from "@/server/diagnostics/repair-cost";
import { RepairCostView } from "@/features/diagnostics/repair-cost-view";

export default async function RepairCostPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
  const user=await requireCurrentUser(),filters=await searchParams;
  const model=await getRepairCostReport(user,filters).catch(()=>null);
  if(!model)return <section><h1>Repair cost intelligence</h1><p role="alert">Repair cost records could not be loaded. Please try again.</p><Link href="/diagnostics">Back to diagnostics</Link></section>;
  if(model.state==="RESTRICTED")return <section><h1>Repair cost intelligence</h1><p>Management and financial access required for this report.</p><Link href="/diagnostics">Back to diagnostics</Link></section>;
  return <RepairCostView model={model}/>;
}
