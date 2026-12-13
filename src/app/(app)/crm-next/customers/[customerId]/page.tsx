import { RelatedWorkbenches } from "@/features/retail-dms/related-workbenches";
import { canUseAfterSaleAction } from "@/server/crm-next/after-sale-actions";
import { canUseOwnDeals } from "@/server/policies/access";
import { readCustomerWishlist } from "@/server/crm-next/customer-wishlist";
import { customerVehicleToolsEnabled } from "@/server/crm-next/customer-vehicle-tools";
import { canCreateUnifiedCrmCustomerNote } from "@/server/unified-crm/customer-note-access";
import { canOpenDocumentLibrary } from "@/server/document-library/permission-policy";
import { CaptureArchiveError, resolveCaptureTarget } from "@/server/document-library/capture-archive";
import { canWorkInsuranceClaims } from "@/server/claims-workspace/service";
import { canOpenReturningRepair } from "@/server/crm-next/returning-customer-context";
import { readReturningSales, readUsableLinkedVehicles } from "@/server/crm-next/returning-sales";
import { getActiveCustomerAccountTypes, getCustomerCollectionsCard } from "@/features/collections/server/customer-card";
import { CrmNextCustomer360View, CrmNextCustomerRecordUnavailable, CrmNextUnavailable } from "@/features/crm-next/crm-next-shell";
import { requireCurrentUser } from "@/server/auth/current-user";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { getCrmNextOperationalCustomer360 } from "@/server/crm-next/read-model";
import { getCustomerContactDetails } from "@/server/services/customer-contact-details-service";
import { getUnifiedCrmCustomerDuplicateCandidates } from "@/server/services/unified-crm-customer-duplicate-candidate-service";

type CrmNextCustomerPageProps = {
  params: Promise<{ customerId: string }>;
  searchParams?: Promise<{ opportunity?: string }>;
};

export default async function CrmNextCustomerPage({ params, searchParams }: CrmNextCustomerPageProps) {
  const user = await requireCurrentUser();
  const access = resolveCrmNextAccess(user);

  if (!access.allowed) {
    return <CrmNextUnavailable fallbackHref={access.fallbackHref} reason={access.reason} />;
  }

  const { customerId } = await params;
  const query = await searchParams;
  const [{ customer, model }, collections] = await Promise.all([
    getCrmNextOperationalCustomer360(user, customerId),
    // Read-only; empty unless Collections is on for this person and the customer has an account.
    getCustomerCollectionsCard(user, customerId).catch(() => [])
  ]);
  if (!model.operationalRead.sources.some(source => source.id === "customer-360" && source.state === "LIVE_READ")) {
    return <CrmNextCustomerRecordUnavailable userName={model.userName} />;
  }
  const captureEnabled = canOpenDocumentLibrary(user) && await resolveCaptureTarget(user, { type: "CUSTOMER", id: customer.id })
    .then(Boolean).catch(error => {
      if (!(error instanceof CaptureArchiveError && error.status === 403)) {
        console.error("Customer capture access lookup failed", error instanceof Error ? error.name : "Unknown");
      }
      return false;
    });
  const [wishlist, canLinkVehicle, duplicateReview, returningSales, activeAccounts, returningVehicles, repairEnabled, warrantyEnabled] = await Promise.all([
    readCustomerWishlist(user, customer.id).catch(() => null),
    customerVehicleToolsEnabled(user, customer.id).catch(() => false),
    // Check against the scoped customer record, not against masked list values.
    getCustomerContactDetails(user, customer.id, { readMode: "REVIEW", shellMode: "REVIEW" })
      .then(({ contacts }) => getUnifiedCrmCustomerDuplicateCandidates(user, customer.id, {
        displayName: customer.name,
        email: contacts.find(contact => contact.type === "EMAIL")?.value,
        phoneNumber: contacts.find(contact => contact.type === "PHONE")?.value
      }, { readMode: "REVIEW", shellMode: "REVIEW" }))
      .then(result => result.candidates)
      .catch(() => null),
    canUseOwnDeals(user) ? readReturningSales(user, customer.id).catch(() => []) : Promise.resolve([]),
    getActiveCustomerAccountTypes(user, [customer.id]).catch(() => ({})),
    readUsableLinkedVehicles(customer.vehicles).catch(() => []),
    canOpenReturningRepair(user),
    canUseAfterSaleAction(user, "new-case"),
  ]);
  const noteEnabled = canCreateUnifiedCrmCustomerNote(user, { readMode: "REVIEW", shellMode: "REVIEW", commandMode: "REVIEW" });
  const taskEnabled = await canUseAfterSaleAction(user, "new-task");
  const view = (
    <CrmNextCustomer360View
      key={JSON.stringify([customer.id, query?.opportunity])}
      canLinkVehicle={canLinkVehicle}
      dealsEnabled={canUseOwnDeals(user)}
      wishlist={wishlist}
      wishlistEditable={noteEnabled}
      captureEnabled={captureEnabled}
      customer={customer}
      model={model}
      collections={collections}
      returningSales={returningSales}
      returningVehicles={returningVehicles}
      afterSaleAccess={{ repair: repairEnabled, warranty: warrantyEnabled, claim: canWorkInsuranceClaims(user), note: noteEnabled, task: taskEnabled, case: warrantyEnabled }}
      activeAccountTypes={(activeAccounts as Awaited<ReturnType<typeof getActiveCustomerAccountTypes>>)[customer.id] ?? []}
      duplicateReview={duplicateReview}
      initialOpportunityId={typeof query?.opportunity === "string" ? query.opportunity : undefined}
    />
  );
  return process.env.RETAIL_DMS_PILOT === "on" ? <><RelatedWorkbenches user={user} context={{ customerId: customer.id }} />{view}</> : view;
}

