import { notFound, redirect } from "next/navigation";
import { vendorPurchaseActions, vendorPurchaseHref, type VendorPurchaseIntent } from "@/lib/accounting-console/purchases";
import { vendorSectionHref, type VendorSection } from "@/lib/vendor-profile-layout";
import { VendorProfilePage } from "@/features/vendors/vendor-profile-page";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getVendorProfile } from "@/server/vendors/vendor-service";

export type VendorPageQuery = {
  purchaseAction?: string | string[];
  billId?: string | string[];
  reconWorkId?: string | string[];
  batchId?: string | string[];
  source?: string | string[];
};

function safeIdentifier(value: unknown) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,150}$/.test(value) ? value : undefined;
}

export async function renderVendorProfile(vendorId: string, section: VendorSection, query: VendorPageQuery) {
  const action = query.purchaseAction as VendorPurchaseIntent["action"];
  const billId = safeIdentifier(query.billId);
  const reconWorkId = safeIdentifier(query.reconWorkId);
  const purchaseIntent = vendorPurchaseActions.includes(action) && (action === "receive" || action === "batch" || billId)
    ? { action, billId, reconWorkId }
    : undefined;

  // Old bookmarks and Accounting handoffs still open the financial workbench.
  if (section === "overview" && purchaseIntent) redirect(vendorPurchaseHref(vendorId, purchaseIntent.action, billId, reconWorkId));
  const user = await requireCurrentUser(section === "billing" && purchaseIntent
    ? vendorPurchaseHref(vendorId, purchaseIntent.action, billId, reconWorkId).split("#")[0]
    : vendorSectionHref(vendorId, section));

  let readModel: Awaited<ReturnType<typeof getVendorProfile>>;
  try {
    readModel = await getVendorProfile(user, vendorId);
  } catch (error) {
    if (error instanceof Error && error.message === "Vendor not found.") notFound();
    throw error;
  }

  const requestedBatchId = section === "billing" ? safeIdentifier(query.batchId) : undefined;
  const initialBatchId = readModel.vendor.invoiceBatches.find(batch => batch.id === requestedBatchId && batch.status === "OPEN")?.id;
  const fromInvoiceIntake = section === "billing" && query.source === "invoice";
  return <VendorProfilePage
    key={[vendorId, section, purchaseIntent?.action, billId, reconWorkId, initialBatchId, fromInvoiceIntake].join(":")}
    initialReadModel={readModel}
    section={section}
    purchaseIntent={section === "billing" ? purchaseIntent : undefined}
    initialBatchId={initialBatchId}
    fromInvoiceIntake={fromInvoiceIntake}
  />;
}
