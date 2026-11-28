import Link from "next/link";
import { RentalDamageWorkroom } from "@/features/crm-next/rental-damage-workroom";
import { isRentalPathway } from "@/lib/rental-operations";
import { requireCurrentUser } from "@/server/auth/current-user";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { canUseOwnDeals } from "@/server/policies/access";
import { readDealOperations } from "@/server/sales-documents/dashboard-operations";

export default async function RentalDamagePage({ searchParams }: { searchParams: Promise<{ draftId?: string }> }) {
  const { draftId } = await searchParams;
  const actor = await requireCurrentUser(draftId ? `/crm-next/deals/rental-damage?${new URLSearchParams({ draftId })}` : "/crm-next/deals");
  const available = canUseOwnDeals(actor) && resolveCrmNextAccess(actor, { ownDeals: true }).allowed;
  const deal = available && typeof draftId === "string" && draftId.length <= 100
    ? await readDealOperations(actor, { draftId }).catch(() => null) : null;
  if (!draftId || !deal?.rentalActivity || !isRentalPathway(deal.pathway) || deal.draftId !== draftId || deal.draftRevision === null) {
    return <main><h1>Rental damage &amp; theft</h1><p role="alert">This rental or loaner is not available. Open the correct assignment from Deals.</p><Link href="/crm-next/deals?area=rentals">Back to Deals</Link></main>;
  }
  return <RentalDamageWorkroom key={draftId} draftId={draftId} revision={deal.draftRevision} customerName={deal.customerName}
    vehicleReference={deal.vehicleReference} activity={deal.rentalActivity} editable={deal.canEdit || deal.canManage} />;
}
