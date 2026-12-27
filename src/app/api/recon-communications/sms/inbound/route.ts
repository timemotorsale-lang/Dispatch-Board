import { handleReconSmsWebhook, inboundPath } from "@/server/tms-recon/communications/webhook";
import { recordReconInbound } from "@/server/tms-recon/communications/service";
export async function POST(request:Request){return handleReconSmsWebhook(request,inboundPath,recordReconInbound);}
