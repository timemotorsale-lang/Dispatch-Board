import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { canReadTmsReconBoard, getTmsReconBoard } from "@/server/tms-recon/read-service";
import { ReconBoard } from "@/features/tms-recon/recon-board";

export default async function ReconTvPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const user = await requireCurrentUser("/recon-board/tv");
  if (!(await canReadTmsReconBoard(user))) notFound();
  const page = Number((await searchParams).page ?? 1);
  const board = await getTmsReconBoard(user, { tv: true, page: Number.isSafeInteger(page) && page > 0 ? page : 1 });
  return <ReconBoard board={board} tv />;
}
