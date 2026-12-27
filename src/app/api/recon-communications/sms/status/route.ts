import { handleReconSmsWebhook, statusPath } from "@/server/tms-recon/communications/webhook";
import { recordReconSmsStatus } from "@/server/tms-recon/communications/service";
export async function POST(request:Request){return handleReconSmsWebhook(request,statusPath,recordReconSmsStatus);}
