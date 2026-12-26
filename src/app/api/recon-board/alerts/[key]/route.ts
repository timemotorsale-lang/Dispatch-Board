import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { acknowledgeReconAlert } from "@/server/tms-recon/alert-service";

export async function POST(request:Request,{params}:{params:Promise<{key:string}>}){
  const actor=await getCurrentUser();
  if(!actor?.isActive)return NextResponse.json({error:"Authentication required."},{status:401});
  if(request.headers.get("content-type")?.split(";")[0].trim()!=="application/json")return NextResponse.json({error:"JSON required."},{status:400});
  try{
    const value=await request.json().catch(()=>null);
    return NextResponse.json(await acknowledgeReconAlert(actor,(await params).key,value));
  }catch(error){
    const message=error instanceof Error?error.message:"";
    if(message==="Invalid alert request.")return NextResponse.json({error:message},{status:400});
    if(message==="Alert not found."||message==="Recon alerts are disabled."||message.includes("capability required"))return NextResponse.json({error:"Alert not found."},{status:404});
    if(message==="Alert changed. Refresh and review.")return NextResponse.json({error:message},{status:409});
    return NextResponse.json({error:"Could not acknowledge alert. Refresh and review."},{status:500});
  }
}
