import { NextResponse } from "next/server";
import { evaluateCronRequestAuthorization } from "@/server/services/scheduler-attempts";
import { reconcileRapidTracks } from "@/server/tms-recon/track-reconciliation";
import { reconcileClassicMilestones } from "@/server/tms-recon/classic-reconciliation";
import { reconcileReconAlerts } from "@/server/tms-recon/alert-service";
export async function GET(request:Request){
  try{
    if(!evaluateCronRequestAuthorization(request,process.env.CRON_SECRET).isAuthorized)return NextResponse.json({error:"Unauthorized cron request."},{status:401});
    const milestones=await reconcileClassicMilestones(),tracks=await reconcileRapidTracks();
    const alerts=await reconcileReconAlerts();
    return NextResponse.json({milestones,tracks,alerts},{status:milestones.failed||tracks.failed||alerts.failed?500:200});
  }catch{return NextResponse.json({error:"Recon reconciliation failed."},{status:500});}
}
