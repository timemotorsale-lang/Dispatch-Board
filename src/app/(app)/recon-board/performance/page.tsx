import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { canReadTmsReconBoard } from "@/server/tms-recon/read-service";
import { getReconPerformance,normalizePerformanceQuery } from "@/server/tms-recon/performance-service";
import { PerformanceWorkspace } from "@/features/tms-recon/performance-workspace";

export default async function TmsReconPerformancePage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  const user=await requireCurrentUser("/recon-board/performance");
  if(!await canReadTmsReconBoard(user))notFound();
  return <PerformanceWorkspace report={await getReconPerformance(user,normalizePerformanceQuery(await searchParams))}/>;
}
