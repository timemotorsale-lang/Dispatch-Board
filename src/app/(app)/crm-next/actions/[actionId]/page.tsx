import Link from "next/link";
import { readReturningCustomerContext } from "@/server/crm-next/returning-customer-context";
import { CrmNextActionReadinessView, CrmNextUnavailable } from "@/features/crm-next/crm-next-shell";
import { requireCurrentUser } from "@/server/auth/current-user";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { getCrmNextOperatingAction, getCrmNextOperationalCommandCenter, getCrmNextOperationalCustomer360 } from "@/server/crm-next/read-model";

type CrmNextActionPageProps = {
  params: Promise<{ actionId: string }>;
  searchParams?: Promise<{ customerId?: string; intent?: string; vehicleId?: string }>;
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
  return <CrmNextActionReadinessView action={getCrmNextOperatingAction(user, actionId)} customerId={query?.customerId} model={model}
    warranty={warranty ? { returnTo: warranty.returnTo, vehicleLabel: warranty.vehicle ? [warranty.vehicle.vin, warranty.vehicle.label].filter(Boolean).join(" · ").slice(0, 200) : undefined } : undefined} />;
}
