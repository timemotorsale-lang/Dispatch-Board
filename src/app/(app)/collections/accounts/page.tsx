import Link from "next/link";
import styles from "@/features/collections/ui/collections.module.css";
import { hasCollectionsPermission } from "@/features/collections/config/permissions";
import { collectionsAccess } from "@/features/collections/server/access";
import { listAccounts } from "@/features/collections/server/account-service";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { listEligibleCollectionsWorkers } from "@/features/collections/server/task-sync";
import { AccountsScreen } from "@/features/collections/ui/accounts-screen";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { prisma } from "@/server/db/client";

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function CollectionsAccountsPage({ searchParams }: { searchParams?: Search }) {
  const user = await requireCollectionsPage("VIEW");
  const query = (await searchParams) ?? {};
  const value = (key: string) => (typeof query[key] === "string" ? (query[key] as string) : "");
  const data = await listAccounts(user, { q: value("q"), sort: value("sort"), dir: value("dir"), page: Number(value("page")) || 1, type: value("type"), status: value("status") });
  const canAssign = hasCollectionsPermission(user, "EDIT_SETTINGS");
  const access = await collectionsAccess(user, "VIEW");
  const collectors = canAssign
    ? (await listEligibleCollectionsWorkers(prisma, access.organizationId)).map(({ id, name }) => ({ id, name }))
    : [];
  return (
    <CollectionsFrame section="accounts" title="Accounts" description="All imported collection accounts. Select several to change the type or assign a collector." actions={hasCollectionsPermission(user, "IMPORT") ? <Link href="/collections/onboarding" className={styles.button}>Retail handoff</Link> : undefined}>
      <AccountsScreen data={data} query={{ q: value("q"), type: value("type"), status: value("status") }} collectors={collectors} canChangeType={hasCollectionsPermission(user, "CHANGE_ACCOUNT_TYPE")} canAssign={canAssign} />
    </CollectionsFrame>
  );
}
