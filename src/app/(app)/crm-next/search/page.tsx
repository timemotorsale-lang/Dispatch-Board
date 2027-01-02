import { CrmNextSearchView, CrmNextUnavailable } from "@/features/crm-next/crm-next-shell";
import { requireCurrentUser } from "@/server/auth/current-user";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { getActiveCustomerAccountTypes } from "@/features/collections/server/customer-card";
import { getCrmNextOperationalCommandCenter } from "@/server/crm-next/read-model";

type CrmNextSearchPageProps = {
  searchParams?: Promise<{ q?: string; returnAction?: string }>;
};

export default async function CrmNextSearchPage({ searchParams }: CrmNextSearchPageProps) {
  const user = await requireCurrentUser();
  const access = resolveCrmNextAccess(user);

  if (!access.allowed) {
    return <CrmNextUnavailable fallbackHref={access.fallbackHref} reason={access.reason} />;
  }

  const params = await searchParams;
  const model = await getCrmNextOperationalCommandCenter(user, { searchQuery: params?.q });
  const customerIds = [...new Set(model.search.groups.flatMap(group => group.results ?? []).flatMap(result => result.customerId ? [result.customerId] : []))];
  const activeAccounts = params?.q?.trim() && customerIds.length ? await getActiveCustomerAccountTypes(user, customerIds).catch(() => ({})) : {};
  return <CrmNextSearchView model={model} returnAction={params?.returnAction} activeAccounts={activeAccounts} />;
}
