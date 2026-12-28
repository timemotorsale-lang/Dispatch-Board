"use server";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/server/auth/current-user";
import { saveROConcern, type ConcernInput } from "@/server/tms-recon/ro-concern-register";

export type ConcernActionResult = { ok: boolean; message: string };
export async function saveROConcernAction(orderId: string, expectedOrderVersion: number, expectedRegisterVersion: number, _previous: ConcernActionResult, form: FormData): Promise<ConcernActionResult> {
  const user = await getCurrentUser();
  if (!user) return {ok:false,message:"Sign in again before saving."};
  if (!orderId || orderId.length>200) return {ok:false,message:"Repair order unavailable."};
  const get=(name:string)=>{const value=form.get(name);return typeof value==="string"?value.trim():"";};
  let estimateId="",lineKey="";
  try {
    const value=get("estimateLink");
    if(value){
      const link:unknown=JSON.parse(value);
      if(!Array.isArray(link)||link.length!==2||link.some(v=>typeof v!=="string"))throw new Error();
      [estimateId,lineKey]=link;
    }
  } catch { return {ok:false,message:"Select a valid estimate line."}; }
  const input:ConcernInput={expectedOrderVersion,expectedRegisterVersion,idempotencyKey:get("idempotencyKey"),action:get("action"),concernId:get("concernId"),description:get("description"),
    ownerId:get("ownerId"),reviewDate:get("reviewDate"),note:get("note"),workState:get("workState")||"REPORTED",diagnosisId:get("diagnosisId"),estimateId,lineKey,
    sourceOrderId:get("sourceOrderId"),sourceEstimateId:get("sourceEstimateId"),sourceAuthorizationId:get("sourceAuthorizationId"),sourceLineKey:get("sourceLineKey")};
  try {
    const result=await saveROConcern(user,orderId,input);
    revalidatePath("/vehicles/repair-workbench");
    return {ok:true,message:result.duplicate?"Already saved.":"Concern saved. Repair scope and approvals are unchanged."};
  } catch(error) {
    if (error && typeof error==="object" && "code" in error && ["P2034","P2002","VERSION_CONFLICT","IDEMPOTENCY_KEY_REUSED"].includes(String(error.code))) return {ok:false,message:"The record changed, or the request was already used. Reload before retrying."};
    const message=error instanceof Error ? error.message : "";
    if (/^(Check concern|Repair concern|Concern register|Shop Operations|An active repair order|The repair order changed|Concern tracking changed|Choose the accountable|The original recommendation|The prior recommendation|This recommendation|Enter the reported|This concern|The reported concern|Choose a labor line|Choose a diagnosis)/.test(message)) return {ok:false,message};
    return {ok:false,message:"Concern could not be saved. Check access or reload before trying again."};
  }
}
