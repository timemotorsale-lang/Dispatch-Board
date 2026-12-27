import { getCurrentUser } from "@/server/auth/current-user";
import { publishReconCommunication } from "@/server/tms-recon/communications/service";

function reply(value:unknown,status:number){
  return Response.json(value,{status,headers:{"cache-control":"no-store","referrer-policy":"no-referrer"}});
}
function trustedOrigin(request:Request){
  const site=request.headers.get("sec-fetch-site"),origin=request.headers.get("origin");
  if(!origin||site&&site!=="same-origin")return false;
  try {
    const source=new URL(origin);
    return /^https?:$/.test(source.protocol)&&(source.origin===new URL(request.url).origin||(site==="same-origin"&&source.host===request.headers.get("host")));
  }catch{return false;}
}

export async function POST(request:Request){
  if(!trustedOrigin(request))return reply({error:"Use the authenticated Recon workspace."},403);
  if(!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")||!request.body)return reply({error:"Invalid communication request."},400);
  // Strict small envelope; never log or echo raw approval tokens.
  const reader=request.body.getReader(),decoder=new TextDecoder(); let size=0,raw="";
  try {
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>4096){await reader.cancel();return reply({error:"Invalid communication request."},413);}raw+=decoder.decode(value,{stream:true});}
    raw+=decoder.decode();
  }catch{return reply({error:"Invalid communication request."},400);}
  finally{reader.releaseLock();}
  let body:unknown;
  try{body=JSON.parse(raw);}catch{return reply({error:"Invalid communication request."},400);}
  try{
    const result=await publishReconCommunication(await getCurrentUser(),body,{transport:(url,init)=>fetch(url,init)});
    return reply(result,result.duplicate?200:201);
  }catch(error){
    const message=error instanceof Error?error.message:"";
    const known=/^(TMS Recon workspace is disabled|Authentication required|Scoped repair communication authority|Communication scope changed|Live Recon delivery requires|Vehicle capability required|Exact repair order|Invalid communication request|Unexpected communication field|Current customer is unavailable|Communication outcome requires reconciliation)/.test(message);
    return reply({error:known?message:"Communication request could not be completed. Refresh history before trying again."},message.startsWith("Authentication required")?401:message.startsWith("Scoped repair communication authority")||message.startsWith("Vehicle capability required")?403:message.startsWith("TMS Recon workspace is disabled")?404:400);
  }
}
