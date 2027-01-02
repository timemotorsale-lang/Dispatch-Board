import { NextResponse } from "next/server";
import { getDealsUser } from "@/server/auth/workflow-user";
import { isTrustedAppMutation } from "@/lib/app-request-origin";
import { ProductOperationsError } from "@/server/retail-dms/products-domain";
import { readRetailProducts, saveRetailProducts } from "@/server/retail-dms/products-service";
const headers = {"Cache-Control":"private, no-store"};
function failure(error: unknown) {
  if (!(error instanceof ProductOperationsError)) console.error("Retail product operations unavailable.");
  return NextResponse.json({error:error instanceof ProductOperationsError?error.message:"Products workspace is unavailable. Ask a manager to verify the catalog setup and retry."},
    {status:error instanceof ProductOperationsError?error.status:503,headers});
}
export async function GET(request: Request) {
  try {
    const actor = await getDealsUser();
    if (!actor) return NextResponse.json({error:"Sign in to open Products & Accessories."},{status:401,headers});
    const raw = new URL(request.url).searchParams.get("dealNumber");
    const dealNumber = raw===null?undefined:Number(raw);
    if (dealNumber!==undefined && (!Number.isSafeInteger(dealNumber) || dealNumber<=0 || dealNumber>2_147_483_647)) throw new ProductOperationsError("Enter a valid deal number.");
    return NextResponse.json(await readRetailProducts(actor,dealNumber),{headers});
  } catch (error) {return failure(error);}
}
export async function POST(request: Request) {
  if (!isTrustedAppMutation(request)) return NextResponse.json({error:"Open the workspace from this application before saving."},{status:403,headers});
  try {
    const actor = await getDealsUser();
    if (!actor) return NextResponse.json({error:"Sign in to save this record."},{status:401,headers});
    return NextResponse.json(await saveRetailProducts(actor,await request.json().catch(()=>null)),{headers});
  } catch(error) {return failure(error);}
}
