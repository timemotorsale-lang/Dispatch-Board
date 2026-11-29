import Link from "next/link";
import { requireCurrentUser } from "@/server/auth/current-user";
import { AccountingConsole } from "@/features/accounting-console/accounting-console";
import { requireAccountingAccess, AccountingError, type AccountingAccess } from "@/server/accounting-console/policy";

export default async function AccountingConsolePage() {
  const user = await requireCurrentUser("/legal-accounting/accounting");
  let access: AccountingAccess;
  try { access = await requireAccountingAccess(user); }
  catch (error) {
    if (!(error instanceof AccountingError)) throw error;
    return <main><h1>Accounting Console</h1><p>{error.message}</p><Link href="/legal-accounting">Back to Legal &amp; Accounting</Link></main>;
  }
  return <AccountingConsole canReview={access.canReview} canManage={access.canManage} />;
}
