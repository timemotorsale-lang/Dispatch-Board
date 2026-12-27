import {NextResponse} from "next/server";
import {getCurrentUser} from "@/server/auth/current-user";
import {updateReconSettings} from "@/server/tms-recon/settings-service";
import {tmsReconBoardEnabled} from "@/server/tms-recon/read-service";
import {ReconSettingsValidationError} from "@/server/tms-recon/settings";
import {EnterpriseCommandConflictError} from "@/server/enterprise-command/domain";
export async function POST(request:Request) {
  const actor=await getCurrentUser();
  if(!actor?.isActive)return NextResponse.json({error:"Authentication required."},{status:401});
  if(!tmsReconBoardEnabled())return NextResponse.json({error:"TMS Recon is disabled."},{status:403});
  if(request.headers.get("content-type")?.split(";",1)[0].trim().toLowerCase()!=="application/json")return NextResponse.json({error:"JSON update required."},{status:400});
  try {return NextResponse.json(await updateReconSettings(actor,await request.json()));}
  catch(error){
    if(error instanceof EnterpriseCommandConflictError||(error&&typeof error==="object"&&"code" in error&&["P2002","P2034"].includes(String(error.code))))return NextResponse.json({error:"Settings changed. Refresh and review first."},{status:409});
    if(error instanceof Error&&/authority required|Vehicle capability required/.test(error.message))return NextResponse.json({error:"Recon settings authority required."},{status:403});
    if(error instanceof ReconSettingsValidationError)return NextResponse.json({error:error.message.slice(0,300)},{status:400});
    console.error("Recon settings update failed",error);return NextResponse.json({error:"Settings could not be confirmed. Refresh and review before retrying."},{status:500});
  }
}
