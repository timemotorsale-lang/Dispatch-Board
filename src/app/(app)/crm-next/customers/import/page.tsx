import { requireCurrentUser } from "@/server/auth/current-user";
import Link from "next/link";
import { canImportCustomerDirectory } from "@/server/crm-next/customer-directory-import";
import { CustomerDirectoryImportScreen } from "@/features/crm-next/customer-directory-import-screen";
import { listCrmDirectoryReceipts } from "@/server/migration/import-receipts";

export default async function CustomerDirectoryImportPage({ searchParams }: { searchParams: Promise<{ receipt?: string | string[] }> }) {
  const user = await requireCurrentUser();
  if (!canImportCustomerDirectory(user)) return <main style={{ padding: 24 }}><h1>Customer import unavailable</h1><p>A manager in the active CRM workspace is required.</p><Link href="/crm-next/customers">Return to Customer Records</Link></main>;
  const { receipt } = await searchParams;
  const selected = typeof receipt === "string" ? receipt : undefined;
  const receipts = await listCrmDirectoryReceipts(user, selected).catch(() => null);
  if (!receipts) return <main style={{ padding: 24 }}><h1>Customer import unavailable</h1><p>Could not verify import access and retrieve saved receipts. Ask a manager or refresh the page.</p><Link href="/crm-next/customers">Return to Customer Records</Link></main>;
  return <CustomerDirectoryImportScreen receipts={receipts} selectedReceipt={selected} />;
}
