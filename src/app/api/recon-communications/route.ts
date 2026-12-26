import { getCurrentUser } from "@/server/auth/current-user";
import { getReconCommunications, queueReconCommunication } from "@/server/tms-recon/communications/service";
function failure(error:unknown) { const message=error instanceof Error?error.message:"Communication request failed."; const known=/^(TMS Recon workspace is disabled|Authentication required|Scoped repair communication authority|Communication scope changed|Recon communication contact fingerprint key|Channel is OFF|Live Recon delivery requires|Vehicle capability required|Exact repair order|Invalid communication request|Unexpected communication field|Current customer is unavailable)/.test(message); return Response.json({error:known?message:"Communication request could not be completed. Refresh and retry."},{status:message.startsWith("Authentication required")?401:message.startsWith("TMS Recon workspace is disabled")?404:message.startsWith("Scoped repair communication authority")||message.startsWith("Vehicle capability required")?403:400,headers:{"cache-control":"no-store"}}); }
export async function GET(request:Request) {
  try { const id=new URL(request.url).searchParams.get("repairOrderId")??""; if(!id||id.length>100)throw new Error("Exact repair order is required.");return Response.json(await getReconCommunications(await getCurrentUser(),id),{headers:{"cache-control":"no-store"}}); } catch(error){return failure(error);}
}
export async function POST(request:Request) {
  try {const result=await queueReconCommunication(await getCurrentUser(),await request.json().catch(()=>null));return Response.json(result,{status:result.duplicate?200:201,headers:{"cache-control":"no-store"}});} catch(error){return failure(error);}
}
