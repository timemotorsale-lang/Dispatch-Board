import { NextResponse } from "next/server";
import { evaluateCronRequestAuthorization } from "@/server/services/scheduler-attempts";
import { reconcileRapidTracks } from "@/server/tms-recon/track-reconciliation";
import { reconcileClassicMilestones } from "@/server/tms-recon/classic-reconciliation";
export async function GET(request:Request){
  try{
    if(!evaluateCronRequestAuthorization(request,process.env.CRON_SECRET).isAuthorized)return NextResponse.json({error:"Unauthorized cron request."},{status:401});
    const milestones=await reconcileClassicMilestones(),tracks=await reconcileRapidTracks();
    return NextResponse.json({milestones,tracks},{status:milestones.failed||tracks.failed?500:200});
  }catch{return NextResponse.json({error:"Recon reconciliation failed."},{status:500});}
}
