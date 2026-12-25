import Link from "next/link";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { getCutoverPacket } from "@/features/collections/server/cutover-packet";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { CutoverPacketScreen } from "@/features/collections/ui/cutover-packet-screen";

export default async function CutoverPacketPage() {
  const actor = await requireCollectionsPage("APPROVE_MONEY");
  const data = await getCutoverPacket(actor);
  return <CollectionsFrame section="servicing" title="Cutover planning packet" description="Review current software preflight and capture a dated implementation and rollback plan.">
    <Link href="/collections/cutover-readiness">Back to parallel-run readiness</Link>
    <CutoverPacketScreen key={`${data.fingerprint}:${data.packets[0]?.id ?? "new"}`} data={data} />
  </CollectionsFrame>;
}
