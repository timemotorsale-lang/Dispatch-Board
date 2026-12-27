import { getCurrentUser } from "@/server/auth/current-user";
import { listReconUnmatched } from "@/server/tms-recon/communications/service";
export async function GET() {
  try {return Response.json({messages:await listReconUnmatched(await getCurrentUser())},{headers:{"cache-control":"no-store"}});} catch(error){ const msg=error instanceof Error?error.message:"Request failed."; return Response.json({error:msg==="Authentication required."?msg:"Unmatched messages are unavailable or access is restricted."},{status:msg==="Authentication required."?401:msg.startsWith("TMS Recon workspace is disabled")?404:403,headers:{"cache-control":"no-store"}}); }
}
