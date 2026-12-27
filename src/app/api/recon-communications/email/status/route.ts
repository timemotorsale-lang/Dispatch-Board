import { handleReconEmailWebhook } from "@/server/tms-recon/communications/email-webhook";
import { recordReconEmailStatus } from "@/server/tms-recon/communications/service";
export async function POST(request: Request) { return handleReconEmailWebhook(request,recordReconEmailStatus); }
