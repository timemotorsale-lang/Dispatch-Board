import {NextResponse} from "next/server";
import {getCurrentUser} from "@/server/auth/current-user";
import {EnterpriseCommandConflictError} from "@/server/enterprise-command/domain";
import {setReconStaffSummaryPreference} from "@/server/tms-recon/staff-summary";
export async function POST(request:Request){
  const actor=await getCurrentUser();
  if(!actor?.isActive)return NextResponse.json({error:"Authentication required."},{status:401});
  if(request.headers.get("content-type")?.split(";")[0].trim()!=="application/json")return NextResponse.json({error:"JSON required."},{status:400});
  try{return NextResponse.json(await setReconStaffSummaryPreference(actor,await request.json().catch(()=>null)));}
  catch(error){
    const message=error instanceof Error?error.message:"";
    if(message==="Staff summary unavailable.")return NextResponse.json({error:message},{status:404});
    if(message==="Invalid preference.")return NextResponse.json({error:message},{status:400});
    if(error instanceof EnterpriseCommandConflictError)return NextResponse.json({error:"Preference changed. Refresh and review."},{status:409});
    return NextResponse.json({error:"Could not save preference. Refresh and review."},{status:500});
  }
}
