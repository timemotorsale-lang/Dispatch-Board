import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { canReadTmsReconBoard, getTmsReconBoard } from "@/server/tms-recon/read-service";
import { normalizeReconBoardQuery } from "@/server/tms-recon/projection";
import { ReconBoard } from "@/features/tms-recon/recon-board";

export default async function TmsReconPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCurrentUser("/recon-board");
  if (!(await canReadTmsReconBoard(user))) notFound();
  const params = await searchParams;
  const page = Number(params.page ?? 1);
  const board = await getTmsReconBoard(user, { ...normalizeReconBoardQuery(params), page: Number.isSafeInteger(page) && page > 0 ? page : 1 });
  return <ReconBoard board={board} initialView={params.view === "list" ? "list" : "board"} />;
}
