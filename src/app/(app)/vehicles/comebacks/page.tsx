import Link from "next/link";
import { redirect } from "next/navigation";
import { ComebackWorkspace } from "@/features/inventory/comeback-workspace";
import styles from "@/features/inventory/comeback-workspace.module.css";
import { requireCurrentUser } from "@/server/auth/current-user";
import { findRepairComebackOrder, getRepairComebackWorkspace } from "@/server/shop-completion/service";

export default async function ComebacksPage({ searchParams }: { searchParams: Promise<Record<string,string|string[]|undefined>> }) {
  const user = await requireCurrentUser(), params = await searchParams;
  const value = (key: string) => typeof params[key] === "string" ? params[key].trim() : "";
  const id = value("originalOrderId") || value("repairOrderId") || undefined;
  const query = value("q"), number = value("order");
  if (number) {
    const found = await findRepairComebackOrder(user, number).catch(() => null);
    if (found) redirect("/vehicles/comebacks?repairOrderId=" + encodeURIComponent(found.id));
    redirect("/vehicles/comebacks?q=" + encodeURIComponent(number));
  }
  // This server-only suggested due time is calculated once per navigation, not during client rendering.
  // eslint-disable-next-line react-hooks/purity
  const defaultDueAt = new Date(Date.now() + 86400000).toISOString();
  const result = await getRepairComebackWorkspace(user, id, {}, query).then(initial => ({ initial })).catch(() => ({ failed: true as const }));
  return <section>
    <header className={styles.header}><h1>Warranty &amp; comebacks</h1><Link className="button" href="/recon-board/customer-shop">Back to Customer Shop</Link></header>
    <form className={styles.search} action="/vehicles/comebacks" method="get">
      <label>Find original repair order (RO, VIN, vehicle or customer)<input name="order" placeholder="RO number, VIN, vehicle or customer" defaultValue={query} required maxLength={100}/></label>
      <button className="button button-primary" type="submit">Find</button>
      {(id || query) && <Link className="button" href="/vehicles/comebacks">All comeback cases</Link>}
    </form>
    {"failed" in result ? <p role="alert">Comeback records unavailable for this repair order. Check access and try again.</p> :
      <ComebackWorkspace key={[id, query, value("caseId"), value("repairOrderId")].join(":")} initial={JSON.parse(JSON.stringify(result.initial))} repairOrderId={id} initialSearch={query} initialCaseId={value("caseId")} initialFollowUpId={value("originalOrderId") ? value("repairOrderId") : undefined} defaultDueAt={defaultDueAt}/>}
  </section>;
}
