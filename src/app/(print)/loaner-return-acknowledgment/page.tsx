import Link from "next/link";
import { notFound } from "next/navigation";
import { TimeMotorSalesLogo } from "@/components/brand/time-motor-sales-logo";
import { CLAIM_AUTHORIZATION_HEADER as dealership } from "@/lib/claim-customer-authorization";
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
    <header>
      <div className={styles.letterhead}>
        <TimeMotorSalesLogo className={styles.logo} decorative priority />
        <address className={styles.contact}>
          <strong>{dealership.name}</strong>
          <span>{dealership.address}</span>
          <span className={styles.contactLinks}>
            <a href={`tel:+1${dealership.phone.replace(/\D/g, "")}`}>{dealership.phone}</a>
            <a href={`https://${dealership.website}`}>{dealership.website}</a>
            <a href={`mailto:${dealership.email}`}>{dealership.email}</a>
          </span>
        </address>
      </div>
      <h1>Loaner Return Condition Acknowledgment</h1>
      <p>Deal #{document.dealNumber}</p>
    </header>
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
