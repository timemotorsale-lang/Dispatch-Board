import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { ReconTransitionError, transitionTmsReconCard } from "@/server/tms-recon/transition-service";

export async function POST(request:Request,{params}:{params:Promise<{repairOrderId:string}>}) {
  try {
    if (request.headers.get("content-type")?.split(";",1)[0].trim().toLowerCase() !== "application/json") throw new ReconTransitionError("A JSON transition request is required.",400);
    const actor=await getCurrentUser();
    if (!actor?.isActive) throw new ReconTransitionError("Authentication required.",401);
    const body=await request.json().catch(()=>{throw new ReconTransitionError("Invalid JSON transition request.",400);});
    const {repairOrderId}=await params;
    return NextResponse.json(await transitionTmsReconCard(actor,repairOrderId,body));
  } catch(error) {
    if (error instanceof ReconTransitionError) return NextResponse.json({ok:false,error:error.message,...(error.resolutionHref?{resolutionHref:error.resolutionHref}:{})},{status:error.status});
    // Do not expose an unexpected database or infrastructure error to a staff client.
    console.error("TMS Recon stage transition failed",error);
    return NextResponse.json({ok:false,error:"Stage could not be completed. Refresh and try again; if the problem persists, contact a manager."},{status:500});
  }
}
