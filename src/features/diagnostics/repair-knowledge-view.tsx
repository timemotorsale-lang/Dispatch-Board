import Link from "next/link";
import type { RepairKnowledge, VerifiedRepairOutcome } from "@/server/diagnostics/repair-knowledge";
import styles from "./repair-knowledge-view.module.css";

function date(value: string) {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/Chicago" }).format(new Date(value));
}
function Outcome({ outcome }: { outcome: VerifiedRepairOutcome }) {
  return <dl className={styles.outcome}><dt>Confirmed cause</dt><dd>{outcome.cause}</dd><dt>Repair performed</dt><dd>{outcome.correction}</dd>{outcome.outcome && <><dt>Verification</dt><dd>{outcome.outcome}</dd></>}<dt>Verified</dt><dd>{date(outcome.verifiedOn)}</dd></dl>;
}
export function RepairKnowledgeView({ data, back }: { data: RepairKnowledge; back: string }) {
  return <main className={styles.workspace}>
    <header className={styles.header}><div><h1>Repair knowledge</h1><p>{data.vehicleLabel} · {data.concern}</p></div><Link href={back}>Back to case</Link></header>
    {!data.identityAvailable ? <p role="status">Verify the vehicle identity before comparing repair history.</p> : <>
      <div className={styles.metrics}>
        <div><span>Possible repeat orders</span><strong>{data.sameVehicle.length}</strong></div>
        <div><span>Prior orders with verified outcome</span><strong>{data.sameVehicle.filter(item => item.outcome).length}</strong></div>
        <div><span>Similar verified cases</span><strong>{data.similar.length}</strong></div>
      </div>
      <p className={styles.note}>Exact recorded concern matches · up to 30 recent candidates per group · authorized records only. Counts are not repair failure rates.</p>
      <section className={styles.panel}><h2>Same vehicle</h2><p className={styles.note}>A repeated concern is not proof of a failed repair.</p>
        {!data.sameVehicle.length ? <p>No matching prior closed orders found in the reviewed records.</p> : data.sameVehicle.map(item => <details key={item.caseId}>
          <summary><span>{item.order} · {date(item.closedOn)}</span><span className={item.outcome ? styles.verified : styles.pending}>{item.outcome ? "Verified outcome" : "Outcome not verified"}</span></summary>
          {item.outcome && <Outcome outcome={item.outcome} />}<Link href={`/diagnostics/cases/${encodeURIComponent(item.caseId)}`}>Open source case</Link>
        </details>)}
      </section>
      <section className={styles.panel}><h2>Verified repair library</h2><p className={styles.note}>Same current registry year, make, model and recorded concern. Research leads only; verify configuration and cause on this vehicle.</p>
        {!data.similar.length ? <p>No qualifying verified cases found in the reviewed records.</p> : data.similar.map(item => <details key={item.caseId}>
          <summary><span>{item.outcome.cause}</span><span className={styles.verified}>Verified · {date(item.outcome.verifiedOn)}</span></summary>
          <Outcome outcome={item.outcome} /><Link href={`/diagnostics/cases/${encodeURIComponent(item.caseId)}`}>Open source case</Link>
        </details>)}
      </section>
    </>}
  </main>;
}
