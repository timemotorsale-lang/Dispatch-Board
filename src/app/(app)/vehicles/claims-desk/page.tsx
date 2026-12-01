import Link from "next/link";
import { readReturningCustomerContext } from "@/server/crm-next/returning-customer-context";
import { ClaimsDesk } from "@/features/inventory/claims-desk";
import { requireCurrentUser } from "@/server/auth/current-user";
import { claimsWorkspaceDependencies } from "@/server/claims-workspace/repository-factory";
import { getClaimsDeskReadModel } from "@/server/claims-workspace/service";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function ClaimsDeskPage({ searchParams }: { searchParams?: Promise<{ customerId?: string; vehicleId?: string }> } = {}) {
  const user = await requireCurrentUser();
  const model = await getClaimsDeskReadModel(user, await claimsWorkspaceDependencies());

  const params = await searchParams;
  const customer = typeof params?.customerId === "string"
    ? await readReturningCustomerContext(user, params.customerId, typeof params.vehicleId === "string" ? params.vehicleId : undefined).catch(() => null)
    : null;
  if ((params?.customerId || params?.vehicleId) && (!customer || (params.vehicleId && !customer.vehicle))) {
    return <section className="panel-card page-stack">
      <h1>After-sale claim context could not be verified</h1>
      <p>Return to the customer and choose the correct linked vehicle before starting this claim.</p>
      <Link href={customer?.returnTo ?? "/crm-next/customers"}>Back to customer</Link>
    </section>;
  }
  return <ClaimsDesk model={model} returningCustomer={customer ?? undefined} />;
}
