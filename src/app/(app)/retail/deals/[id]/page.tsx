import Link from "next/link";
import { inventoryFormsHref } from "@/lib/inventory-forms-navigation";
import { formsLibraryDealHref } from "@/lib/forms-library-navigation";
import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { readRetailWorkbench } from "@/server/retail-dms/workbench";
import { tradeReconciliationReminder } from "@/features/retail-dms/workbench-model";
import { WorkbenchCashTerms, WorkbenchHandoff, WorkbenchOperations } from "@/features/retail-dms/workbench-tools";
import { RETAIL_FINANCE_PATHWAYS, retailDealEditor } from "@/features/retail-dms/routes";
import styles from "./workbench.module.css";

const when = (date: Date | string) => new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short"
}).format(new Date(date));

export default async function RetailDealPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireCurrentUser("/retail/deals/" + encodeURIComponent(id));
  const deal = await readRetailWorkbench(user, id);
  if (!deal) notFound();
  const editor = "/crm-next/deals/start?draftId=" + encodeURIComponent(id);
  const custody = deal.delivery
    ? when(deal.delivery.occurredAt) + " · " + deal.delivery.actorName +
      (deal.delivery.unwind ? " · Unwind " + deal.delivery.unwind : "")
    : "Unverified";
  const tradeReminder = deal.trade && tradeReconciliationReminder(deal.dealNumber, deal.stock, deal.trade);
  const tradeDocuments = deal.rows.find(row => row.id === "trade-documents");
  const handoff = [
    "Deal #" + deal.dealNumber + " · " + deal.buyer + " · Stock " + deal.stock,
    "Owner: " + deal.owner + ". Deal status: " + deal.status.replaceAll("_", " ").toLowerCase() + ".",
    "Next: " + deal.action.label + ". " + deal.action.detail,
    "Funds: " + (deal.evidence?.payment ?? "Unavailable") + ".",
    "Custody: " + custody + ".",
    "Saved deal revision " + deal.revision + "."
  ].join("\n");
  return <article className={styles.workbench}>
    <nav aria-label="Workspace"><Link href="/retail">Retail Today</Link></nav>
    <header><p>Deal Workbench · #{deal.dealNumber}</p><h1>{deal.buyer}</h1>
      <p>{deal.vehicle} · Stock {deal.stock}</p>
      <dl className={styles.facts}><div><dt>Owner</dt><dd>{deal.owner}</dd></div>
        <div><dt>Structure</dt><dd>{deal.pathway}</dd></div>
        <div><dt>Deal status</dt><dd>{deal.status.replaceAll("_", " ")}</dd></div>
        {deal.highlights.slice(0, 1).map(line => <div key={line.label}><dt>{line.label}</dt><dd>{line.value}</dd></div>)}
      </dl>
    </header>
    {deal.own && deal.status === "IN_PROGRESS" && !deal.action.href?.startsWith("#deal-history") && <nav className={styles.dealLinks} aria-label="Deal work areas">
      <Link href={retailDealEditor(id)} prefetch={false}>{Object.hasOwn(RETAIL_FINANCE_PATHWAYS, deal.pathwayId) ? "Financing terms" : "Desk deal"}</Link>
      {deal.pathwayId === "bhph" && <Link href={retailDealEditor(id, "products")} prefetch={false}>Products &amp; accessories</Link>}
      {deal.canReadPaperwork && <Link href={retailDealEditor(id, "documents")} prefetch={false}>Deal documents</Link>}
      {deal.canReadPaperwork && deal.inventoryVehicleId && <Link href={inventoryFormsHref(deal.inventoryVehicleId, "/retail/deals/" + encodeURIComponent(id), deal.inventoryUnitId)}>Inventory forms</Link>}
    </nav>}
    <section className={styles.next} aria-label="Next action"><h2>{deal.action.label}</h2>
      <p>{deal.action.detail}</p>{deal.action.href && <Link href={deal.action.href} prefetch={false}>{deal.action.label}</Link>}
    </section>
    <details id="cash-terms" open={!deal.own && Boolean(deal.cashTerms)}><summary>Terms and trade-in</summary>
      {deal.termsError && <p role="alert">{deal.termsError}</p>}
      <dl className={styles.facts}>{[...deal.highlights, ...deal.terms].map(line =>
        <div key={line.label}><dt>{line.label}</dt><dd>{line.value}</dd></div>)}</dl>
      {deal.trade && <section><h3>Trade-in worksheet</h3><p>{deal.trade.vehicle || "Trade vehicle unspecified"} · {deal.trade.vin || "VIN missing"}</p>
        <p>Net trade equity: {deal.trade.equity ?? "Unavailable"}</p>{deal.trade.blockers.map(message => <p key={message}>{message}</p>)}
        <p>{tradeDocuments ? <Link href={tradeDocuments.href}>Review trade documents and payoff evidence</Link> : "Prepare the trade documents in Deal Desk."}</p>
        {deal.own && deal.canReadPaperwork && !deal.trade.blockers.length && <Link href={formsLibraryDealHref(id, "retail-sale", ["trade-documents"])}>Prepare the trade-in form</Link>}
      </section>}
      {deal.cashTerms && <WorkbenchCashTerms key={deal.revision} terms={deal.cashTerms} />}
      {deal.own && <Link href={editor + "&section=terms"}>Open saved terms in Deal Desk</Link>}
    </details>
    <details><summary>Paperwork and signed versions</summary>
      <p>{deal.packetError || (deal.packetState ? "Packet status: " + deal.packetState.replaceAll("_", " ")
        : deal.canReadPaperwork ? "No linked packet found." : "Sales Documents access is restricted.")}</p>
      {deal.rows.length > 0 && <ul>{deal.rows.map(row => <li key={row.id}><Link href={row.href}>{row.label}</Link>
        {" · "}{row.state}{row.note && <p>{row.note}</p>}</li>)}</ul>}
      {deal.versions.map(version => <p key={version.id}>Version {version.version} · {version.disposition} · {when(version.finalizedAt)} · {version.finalizedBy}</p>)}
      {deal.packetHref && <Link href={deal.packetHref}>Open source packet</Link>}
    </details>
    <details><summary>Payment, delivery and title</summary>
      <dl className={styles.facts}><div><dt>Verified payment activity</dt><dd>{deal.evidence?.payment ?? "Unavailable"}</dd></div>
        <div><dt>Physical delivery</dt><dd>{custody}</dd></div>
        <div><dt>Title review</dt><dd>{deal.evidence?.title ?? "Unavailable"}</dd></div></dl>
    </details>
    <details><summary>Promises and follow-ups</summary>
      {deal.promise && <p>Written promise: {deal.promise.text}{deal.promise.due && " · Due " + deal.promise.due}</p>}
      {deal.followups.length ? <ul>{deal.followups.map(task => <li key={task.id}><Link href={"/tasks/" + encodeURIComponent(task.id)}>{task.title}</Link>
        {" · "}{task.status.replaceAll("_", " ")} · {task.assignedUser.name} · {when(task.dueAt)}</li>)}</ul> : <p>No linked follow-ups visible.</p>}
      {deal.operationsAllowed && !deal.packetError && <WorkbenchOperations tradeReminder={tradeReminder} deal={{ draftId: id, pathway: deal.pathwayId, customerName: deal.buyer }} />}
    </details>
    <details id="deal-history"><summary>Deal history</summary><p>Revision {deal.revision} · {when(deal.updatedAt)}</p>
      {deal.history.map((row, index) => <p key={index}>{row.action || "Status update"} · {row.status} · {row.at}</p>)}
    </details>
    <WorkbenchHandoff key={handoff} draft={handoff} />
  </article>;
}
