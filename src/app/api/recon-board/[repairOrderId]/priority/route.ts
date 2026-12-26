import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { EnterpriseCommandConflictError } from "@/server/enterprise-command/domain";
import { normalizePriorityOverride,setPriorityOverride } from "@/server/tms-recon/priority-overrides";
import { tmsReconBoardEnabled } from "@/server/tms-recon/read-service";
export async function POST(request:Request,{params}:{params:Promise<{repairOrderId:string}>}) {
  const actor=await getCurrentUser();if(!actor?.isActive)return NextResponse.json({error:"Authentication required."},{status:401});
  if(!tmsReconBoardEnabled())return NextResponse.json({error:"TMS Recon disabled."},{status:403});
  if(request.headers.get("content-type")?.split(";",1)[0].trim().toLowerCase()!=="application/json")return NextResponse.json({error:"JSON required."},{status:400});
  let body:unknown;try{body=await request.json();normalizePriorityOverride(body,new Date());}catch(e){return NextResponse.json({error:e instanceof Error?e.message:"Invalid request."},{status:400});}
  try{return NextResponse.json(await setPriorityOverride(actor,(await params).repairOrderId,body));}catch(e){const message=e instanceof Error?e.message:"";if(e instanceof EnterpriseCommandConflictError||e&&typeof e==="object"&&"code" in e&&["P2034","P2002"].includes(String(e.code)))return NextResponse.json({error:"Priority changed. Refresh and review."},{status:409});if(/authority|required|NO_ACCESSIBLE_LOCATION/i.test(message))return NextResponse.json({error:"Scoped dispatcher authority required."},{status:403});if(/not found/i.test(message))return NextResponse.json({error:"Open order not found."},{status:404});return NextResponse.json({error:"Priority change not confirmed."},{status:500});}
}
