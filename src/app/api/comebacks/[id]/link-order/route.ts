import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { attachRepairComebackOrder } from "@/server/shop-completion/service";

export async function POST(request:Request,{params}:{params:Promise<{id:string}>}){
  try{
    const {id}=await params;
    return NextResponse.json(await attachRepairComebackOrder(await getCurrentUser(),id,await request.json()));
  }catch(error){
    const message=error instanceof Error?error.message:"Follow-up link failed.";
    return NextResponse.json({error:message},{status:/version|Idempotency|already linked/i.test(message)?409:message==="Authentication required."?401:message.startsWith("Vehicle capability required")?403:400});
  }
}
