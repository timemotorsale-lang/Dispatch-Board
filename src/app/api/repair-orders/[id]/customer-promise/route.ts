import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { EnterpriseCommandConflictError } from "@/server/enterprise-command/domain";
import { getCustomerPromise, recordCustomerPromise } from "@/server/repair-order/customer-promise-service";
const headers={"Cache-Control":"no-store"};
function failure(error:unknown){
  const code=error&&typeof error==="object"&&"code" in error?String(error.code):"";
  const message=error instanceof Error?error.message:"Customer promise request failed.";
  const conflict=error instanceof EnterpriseCommandConflictError||["P2002","P2034","P2025"].includes(code),unknown=error instanceof Error&&error.name.startsWith("Prisma")&&!conflict;
  return NextResponse.json({error:unknown?"Save outcome uncertain. Retry the same request to recover its result.":conflict?"Promise or repair order changed. Refresh and review; retry the original request if the first outcome is uncertain.":message},{status:message==="Authentication required."?401:message.startsWith("Vehicle capability required")?403:message==="Customer repair order not found."?404:conflict?409:unknown?503:400,headers});
}
export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}){try{return NextResponse.json(await getCustomerPromise(await getCurrentUser(),(await params).id),{headers});}catch(error){return failure(error);}}
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}){try{return NextResponse.json(await recordCustomerPromise(await getCurrentUser(),(await params).id,await request.json().catch(()=>null)),{headers});}catch(error){return failure(error);}}
