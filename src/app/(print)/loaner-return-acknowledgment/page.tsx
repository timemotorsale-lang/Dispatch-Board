import Link from "next/link";
import { notFound } from "next/navigation";
import { loanerConditionItems, type LoanerConditionKey } from "@/lib/loaner-return-inspection";
import { getDealsUser } from "@/server/auth/workflow-user";
import { readLoanerAcknowledgment } from "@/server/deal-continuity/service";
import { PrintAcknowledgment } from "./print-acknowledgment";
import styles from "./print-acknowledgment.module.css";

export default async function LoanerReturnAcknowledgment({ searchParams }: { searchParams: Promise<{ draftId?: string; bookingId?: string }> }) {
  const { draftId, bookingId } = await searchParams;
  if (typeof draftId !== "string" || typeof bookingId !== "string") notFound();
  const document = await readLoanerAcknowledgment(await getDealsUser(), draftId, bookingId).catch(() => null);
  if (!document) notFound();
  const date = (value: Date) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Chicago" }).format(value);
  return <main className={styles.page}>
    <nav className={styles.controls}>
      <Link href={`/crm-next/deals/start?${new URLSearchParams({ draftId, rentalAction: "COMPLETE" })}#rental-checkout`}>Back to loaner return</Link>
      <PrintAcknowledgment />
    </nav>
    <h1>Loaner Return Condition Acknowledgment</h1>
    <p>Time Motor Sales · Deal #{document.dealNumber}</p>
    <dl className={styles.facts}>
      <div><dt>Renter</dt><dd>{document.customer}</dd></div><div><dt>Vehicle</dt><dd>{document.vehicle}</dd></div>
      <div><dt>Returned</dt><dd>{date(document.returnedAt)} CT</dd></div><div><dt>Inspection recorded</dt><dd>{date(document.inspectedAt)} CT</dd></div>
    </dl>
    <h2>Condition check</h2>
    <ul>{(Object.entries(loanerConditionItems) as [LoanerConditionKey, string][]).map(([key, label]) => <li key={key}>
      {label} · {document.inspection.checks[key] === "OK" ? "OK" : "Issue noted"}</li>)}</ul>
    <h2>Observed condition</h2>
    <p className={styles.notes}>{document.inspection.notes}</p>
    <p>My signature acknowledges that I received this record of the condition noted at return. It does not admit fault or authorize a charge.</p>
    <div className={styles.signature}>Renter signature __________________________ <span>Date ______________</span></div>
    <div className={styles.signature}>Staff name _______________________________ <span>Date ______________</span></div>
  </main>;
}
