import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { confirmDispatcherResponsibility, DispatcherResponsibilityError, getDispatcherResponsibility } from "@/server/tms-recon/dispatcher-service";

function failure(error:unknown) {
  if(error instanceof DispatcherResponsibilityError)return NextResponse.json({error:error.message},{status:error.status});
  console.error("Dispatcher responsibility operation failed",error);
  return NextResponse.json({error:"Dispatcher responsibility could not be confirmed. Refresh and review."},{status:500});
}
export async function GET(request:Request){
  try{
    const actor=await getCurrentUser(),locationId=new URL(request.url).searchParams.get("locationId")??"";
    return NextResponse.json(await getDispatcherResponsibility(actor,locationId),{headers:{"Cache-Control":"no-store"}});
  }catch(error){return failure(error);}
}
export async function POST(request:Request){
  try{
    if(request.headers.get("content-type")?.split(";",1)[0].trim().toLowerCase()!=="application/json")throw new DispatcherResponsibilityError("JSON dispatcher command required.");
    const actor=await getCurrentUser();
    const value=await request.json().catch(()=>{throw new DispatcherResponsibilityError("Invalid JSON command.");});
    return NextResponse.json(await confirmDispatcherResponsibility(actor,value));
  }catch(error){return failure(error);}
}
