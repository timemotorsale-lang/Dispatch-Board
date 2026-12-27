import Link from "next/link";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getCustomerPromise } from "@/server/repair-order/customer-promise-service";
import { CustomerPromiseWorkspace } from "@/features/inventory/customer-promise-workspace";
export default async function CustomerPromisePage({params,searchParams}:{params:Promise<{id:string}>;searchParams:Promise<{from?:string,returnTo?:string}>}){
  const {id}=await params,{from,returnTo}=await searchParams;
  const user=await requireCurrentUser(`/vehicles/repair-orders/${encodeURIComponent(id)}/customer-promise`);
  const safeReturn=typeof returnTo==="string"&&returnTo.length<=2000&&/^\/recon-board(?:\/search)?(?:\?|$)/.test(returnTo)&&!returnTo.includes("\\")&&!returnTo.includes("#")&&[...returnTo].every(char=>char.charCodeAt(0)>=32)?returnTo:"/recon-board";
  const back=from==="recon"?safeReturn:`/vehicles/repair-workbench?repairOrderId=${encodeURIComponent(id)}`;
  let data:Awaited<ReturnType<typeof getCustomerPromise>>;
  try{data=await getCustomerPromise(user,id);}catch{return <section className="panel-card page-stack"><h1>Customer promise unavailable</h1><p>The repair order or its location is not available to your account.</p><Link href={back}>Return to work</Link></section>;}
  return <CustomerPromiseWorkspace initial={data} back={back}/>;
}
