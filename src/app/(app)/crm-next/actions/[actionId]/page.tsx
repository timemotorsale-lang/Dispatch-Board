import Link from "next/link";
import { listAfterSaleTaskTemplates } from "@/server/crm-next/after-sale-task-templates";
import { canManageTaskTemplates } from "@/server/policies/access";
import { afterSaleActionId, afterSaleCustomerHref } from "@/features/crm-next/customer-work-categories";
import { canUseAfterSaleAction } from "@/server/crm-next/after-sale-actions";
import { readReturningCustomerContext } from "@/server/crm-next/returning-customer-context";
import { CrmNextActionReadinessView, CrmNextUnavailable } from "@/features/crm-next/crm-next-shell";
import { requireCurrentUser } from "@/server/auth/current-user";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { getCrmNextOperatingAction, getCrmNextOperationalCommandCenter, getCrmNextOperationalCustomer360 } from "@/server/crm-next/read-model";

type CrmNextActionPageProps = {
  params: Promise<{ actionId: string }>;
  searchParams?: Promise<{ customerId?: string; intent?: string; vehicleId?: string; from?: string }>;
};

export default async function CrmNextActionPage({ params, searchParams }: CrmNextActionPageProps) {
  const user = await requireCurrentUser();
  const access = resolveCrmNextAccess(user);

  if (!access.allowed) {
    return <CrmNextUnavailable fallbackHref={access.fallbackHref} reason={access.reason} />;
  }

  const { actionId } = await params;
  const query = await searchParams;
  const model = query?.customerId
    ? (await getCrmNextOperationalCustomer360(user, query.customerId)).model
    : await getCrmNextOperationalCommandCenter(user);
  const afterSale = query?.from === "after-sale" && query.intent !== "warranty" ? afterSaleActionId(actionId) : undefined;
  if (afterSale && (!query?.customerId ||
      !model.operationalRead.sources.some(source => source.id === "customer-360" && source.state === "LIVE_READ") ||
      !await canUseAfterSaleAction(user, afterSale))) {
    return <section className="panel-card page-stack">
      <h1>After-sale action unavailable</h1>
      <p>Open a customer you can access and choose an available action.</p>
      <Link href={query?.customerId ? afterSaleCustomerHref(query.customerId) : "/crm-next/customers"}>Back to after-sale support</Link>
    </section>;
  }
  const warrantyRequested = actionId === "new-case" && query?.intent === "warranty";
  const warranty = warrantyRequested && typeof query?.customerId === "string"
    ? await readReturningCustomerContext(user, query.customerId, typeof query.vehicleId === "string" ? query.vehicleId : undefined).catch(() => null)
    : null;
  if (warrantyRequested && (!warranty || (query?.vehicleId && !warranty.vehicle))) {
    return <section className="panel-card page-stack">
      <h1>Warranty context could not be verified</h1>
      <p>Return to the customer and choose the correct linked vehicle before logging the concern.</p>
      <Link href={warranty?.returnTo ?? "/crm-next/customers"}>Back to customer</Link>
    </section>;
  }
  const taskTemplates = afterSale === "new-task"
    ? await listAfterSaleTaskTemplates(user).catch(() => null)
    : undefined;
  return <CrmNextActionReadinessView taskTemplates={taskTemplates} manageTaskTemplates={afterSale === "new-task" && canManageTaskTemplates(user)} action={getCrmNextOperatingAction(user, actionId)} customerId={query?.customerId} model={model} afterSale={afterSale}
    warranty={warranty ? { returnTo: warranty.returnTo, vehicleLabel: warranty.vehicle ? [warranty.vehicle.vin, warranty.vehicle.label].filter(Boolean).join(" · ").slice(0, 200) : undefined } : undefined} />;
}
