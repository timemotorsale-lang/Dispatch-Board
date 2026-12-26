import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { EnterpriseCommandConflictError } from "@/server/enterprise-command/domain";
import { assessTmsReconOrder, normalizeReconAssessment } from "@/server/tms-recon/overlay-service";
import { tmsReconBoardEnabled } from "@/server/tms-recon/read-service";

export async function POST(request:Request,{params}:{params:Promise<{repairOrderId:string}>}) {
  const actor=await getCurrentUser();
  if(!actor?.isActive)return NextResponse.json({error:"Authentication required."},{status:401});
  if(!tmsReconBoardEnabled())return NextResponse.json({error:"TMS Recon is disabled."},{status:403});
  if(request.headers.get("content-type")?.split(";",1)[0].trim().toLowerCase()!=="application/json")return NextResponse.json({error:"JSON assessment required."},{status:400});
  let body:unknown;
  try {body=await request.json();normalizeReconAssessment(body);}
  catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Invalid assessment."},{status:400});}
  try {const {repairOrderId}=await params;return NextResponse.json(await assessTmsReconOrder(actor,repairOrderId,body));}
  catch(error){
    if(error instanceof EnterpriseCommandConflictError||(error&&typeof error==="object"&&"code" in error&&["P2002","P2034"].includes(String(error.code))))return NextResponse.json({error:"Assessment changed. Refresh and review first."},{status:409});
    const message=error instanceof Error?error.message:"";
    if(/authority|Vehicle capability required|mutations are not enabled/.test(message))return NextResponse.json({error:"Scoped assessment authority required."},{status:403});
    if(/was not found/.test(message))return NextResponse.json({error:"Open inventory repair order was not found."},{status:404});
    if(/Assessment changed|exception is not available|Track scope must be reconciled/.test(message))return NextResponse.json({error:message},{status:409});
    console.error("Recon assessment failed",error);return NextResponse.json({error:"Assessment could not be confirmed. Retry the same request or review the latest version."},{status:500});
  }
}
