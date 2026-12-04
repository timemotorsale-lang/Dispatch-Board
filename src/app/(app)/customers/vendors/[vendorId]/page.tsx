import { notFound } from "next/navigation";
import { vendorPurchaseActions, type VendorPurchaseIntent } from "@/lib/accounting-console/purchases";

import { VendorProfilePage } from "@/features/vendors/vendor-profile-page";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getVendorProfile } from "@/server/vendors/vendor-service";

export default async function CustomerVendorProfilePage({ params, searchParams }: { params: Promise<{ vendorId: string }>; searchParams: Promise<{ purchaseAction?: string; billId?: string }> }) {
  const user = await requireCurrentUser();
  const { vendorId } = await params;
  let readModel: Awaited<ReturnType<typeof getVendorProfile>>;

  try {
    readModel = await getVendorProfile(user, vendorId);
  } catch (error) {
    if (error instanceof Error && error.message === "Vendor not found.") {
      notFound();
    }

    throw error;
  }

  const query = await searchParams;
  const action = query.purchaseAction as VendorPurchaseIntent["action"];
  const billId = typeof query.billId === "string" && /^[A-Za-z0-9_-]{1,150}$/.test(query.billId) ? query.billId : undefined;
  const purchaseIntent = vendorPurchaseActions.includes(action) && (action === "receive" || action === "batch" || billId) ? { action, billId } : undefined;
  return <VendorProfilePage key={[vendorId, purchaseIntent?.action, purchaseIntent?.billId].join(":")} initialReadModel={readModel} purchaseIntent={purchaseIntent} />;
}
