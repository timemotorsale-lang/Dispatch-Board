import { NextResponse } from "next/server";
import { evaluateCronRequestAuthorization } from "@/server/services/scheduler-attempts";
import { reconcileRapidTracks } from "@/server/tms-recon/track-reconciliation";
import { reconcileClassicMilestones } from "@/server/tms-recon/classic-reconciliation";
import { reconcileReconAlerts } from "@/server/tms-recon/alert-service";
import { publishReconStaffMorningSummary,reconcileReconStaffMorningSummary } from "@/server/tms-recon/staff-summary";
import { staffSummaryBinding } from "@/server/tms-recon/staff-summary-domain";
import { reconcileReconStaffUrgentSms } from "@/server/tms-recon/staff-escalation-sms";
export async function GET(request:Request){
  try{
    if(!evaluateCronRequestAuthorization(request,process.env.CRON_SECRET).isAuthorized)return NextResponse.json({error:"Unauthorized cron request."},{status:401});
    const milestones=await reconcileClassicMilestones(),tracks=await reconcileRapidTracks();
    const alerts=await reconcileReconAlerts();
    const staffSummary=alerts.enabled&&!alerts.failed&&!milestones.failed&&!tracks.failed?(staffSummaryBinding()?.mode==="LIVE"?await publishReconStaffMorningSummary({transport:(url,init)=>fetch(url,init)}):await reconcileReconStaffMorningSummary()):{state:"SKIPPED"};
    const staffUrgentSms=alerts.enabled&&!alerts.failed&&!milestones.failed&&!tracks.failed?reconcileReconStaffUrgentSms():{state:"SKIPPED",attempted:false};
    return NextResponse.json({milestones,tracks,alerts,staffSummary,staffUrgentSms},{status:milestones.failed||tracks.failed||alerts.failed?500:200});
  }catch{return NextResponse.json({error:"Recon reconciliation failed."},{status:500});}
}
