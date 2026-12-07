import Link from "next/link";
import { ArrowDownToLine, ArrowRight, ArrowUpFromLine, Clock, Globe } from "lucide-react";
import styles from "./inventory-transfer-workspace.module.css";

const base = "/vehicles/import-export";
export function InventoryTransferOverview({ showDealerCenter }: { showDealerCenter: boolean }) {
  return <>
    <header className={styles.sectionHeading}><h2>Transfer desk</h2><span className={styles.badge}>Staff tools</span></header>
    <p>Choose what you need to do. File transfers and public publishing are separate.</p>
    <div className={styles.transferTaskGrid}>
      <section className={styles.transferTask}>
        <h3><ArrowUpFromLine size={18} /> Bring inventory in</h3>
        <p>Preview rows, resolve duplicates, and create new registry records. Imports do not replace existing records.</p>
        <Link className={styles.taskLink} href={base + "?mode=import"}>Import a spreadsheet <ArrowRight size={15} /></Link>
        <Link href={base + "?mode=import&kind=documents"}>Review purchase documents</Link>
        {showDealerCenter && <Link href="/dealercenter-reports?kind=INVENTORY">Open DealerCenter reports</Link>}
      </section>
      <section className={styles.transferTask}>
        <h3><ArrowDownToLine size={18} /> Download inventory</h3>
        <p>Choose open or closed cycles, select columns, and review a CSV, TSV, or JSON file before handing it off.</p>
        <Link className={styles.taskLink} href={base + "?mode=export"}>Build an export <ArrowRight size={15} /></Link>
      </section>
      <section className={styles.transferTask}>
        <h3><Globe size={18} /> Publish listing feeds</h3>
        <p>Find what blocks a vehicle, release eligible listings, and check whether a receiver pulled the latest feed.</p>
        <Link className={styles.taskLink} href={base + "?mode=publish"}>Open publishing tools <ArrowRight size={15} /></Link>
      </section>
      <section className={styles.transferTask}>
        <h3><Clock size={18} /> Reopen previous work</h3>
        <p>Review import outcomes, reopen a completed batch, or check when a listing feed was released or withdrawn.</p>
        <Link className={styles.taskLink} href={base + "?mode=import&history=1"}>Open import history <ArrowRight size={15} /></Link>
        <Link href={base + "?mode=publish&view=history"}>Open publishing history</Link>
      </section>
    </div>
  </>;
}
