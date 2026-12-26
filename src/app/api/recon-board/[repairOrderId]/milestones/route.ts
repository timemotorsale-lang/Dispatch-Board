import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { commandReconMilestone, listReconMilestoneOptions, ReconMilestoneError } from "@/server/tms-recon/milestone-service";

export async function POST(request: Request,{params}:{params:Promise<{repairOrderId:string}>}) {
  try {
    if(request.headers.get("content-type")?.split(";",1)[0].trim().toLowerCase()!=="application/json")throw new ReconMilestoneError("JSON milestone command required.");
    const actor=await getCurrentUser();
    const {repairOrderId}=await params;
    const data=await request.json().catch(()=>{throw new ReconMilestoneError("Invalid JSON command.");});
    return NextResponse.json(await commandReconMilestone(actor,repairOrderId,data));
  } catch(error) {
    if(error instanceof ReconMilestoneError)return NextResponse.json({error:error.message},{status:error.status});
    console.error("Recon milestone command failed",error);
    return NextResponse.json({error:"Milestone update could not be confirmed. Refresh and review before retrying."},{status:500});
  }
}

export async function GET(_request:Request,{params}:{params:Promise<{repairOrderId:string}>}) {
  try {
    const actor=await getCurrentUser();
    const {repairOrderId}=await params;
    return NextResponse.json(await listReconMilestoneOptions(actor,repairOrderId),{headers:{"Cache-Control":"no-store"}});
  } catch(error) {
    if(error instanceof ReconMilestoneError)return NextResponse.json({error:error.message},{status:error.status});
    console.error("Recon milestone options failed",error);
    return NextResponse.json({error:"Milestone options are unavailable."},{status:500});
  }
}
