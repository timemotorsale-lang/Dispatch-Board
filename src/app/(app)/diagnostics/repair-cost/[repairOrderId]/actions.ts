"use server";
import { getCurrentUser } from "@/server/auth/current-user";
import { saveActualCostReview } from "@/server/diagnostics/repair-actual-cost";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

export async function recordActualCost(id:string,_previous:{error:string},form:FormData){
  const actor=await getCurrentUser();
  if(!actor)return {error:"Sign in again to save this review."};
  try{await saveActualCostReview(actor,id,Object.fromEntries(form));}
  catch(error){
    const message=error instanceof Error?error.message:"";
    return {error:message.includes("Prisma")||message.includes("invocation")||!message?"Review could not be saved. Refresh and try again.":message};
  }
  revalidatePath("/diagnostics/repair-cost");
  redirect("/diagnostics/repair-cost/"+encodeURIComponent(id)+"?saved=1");
}
