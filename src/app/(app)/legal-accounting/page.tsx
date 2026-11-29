import Link from "next/link";
import { requireCurrentUser } from "@/server/auth/current-user";
import { requireAccountingAccess, AccountingError } from "@/server/accounting-console/policy";

export default async function LegalAccountingPage() {
  const user = await requireCurrentUser("/legal-accounting");
  try { await requireAccountingAccess(user); }
  catch (error) {
    if (!(error instanceof AccountingError)) throw error;
    return <main><h1>Legal &amp; Accounting</h1><p>{error.message}</p></main>;
  }
  return <main style={{ display: "grid", gap: 12, padding: 20 }}>
    <div><h1>Legal &amp; Accounting</h1><p>Bookkeeping and reconciliation for Time Motor Sales.</p></div>
    <section style={{ border: "1px solid var(--border, #cbd5e1)", padding: 16, borderRadius: 10, maxWidth: 660 }} aria-label="Accounting Console">
      <h2>Accounting Console</h2><p>Import financial activity, resolve exceptions, and reconcile accounts alongside Wave.</p>
      <Link href="/legal-accounting/accounting">Open Accounting Console</Link>
    </section>
  </main>;
}
