import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { getRepairComebackWorkspace } from "@/server/shop-completion/service";
export async function GET(request:Request){
  try{
    const params=new URL(request.url).searchParams;
    const id=params.get("repairOrderId")??undefined;
    return NextResponse.json(await getRepairComebackWorkspace(await getCurrentUser(),id,{},params.get("q")??""),{headers:{"Cache-Control":"private, no-store"}});
  }catch(error){
    const message=error instanceof Error?error.message:"Comeback records unavailable.";
    const status=message==="Authentication required."?401:message.startsWith("Vehicle capability required")?403:503;
    return NextResponse.json({error:status===503?"Comeback records unavailable.":message},{status,headers:{"Cache-Control":"private, no-store"}});
  }
}
