"use client";

import type { ReactNode } from "react";
import styles from "./collections.module.css";

type Sheet = readonly [string, string];
export function AccountWorkbook({ id, title, sheets, selected, onSelect, pages }: {
  id: string; title: string; sheets: readonly Sheet[]; selected: string; onSelect: (key: string) => void; pages: Record<string, ReactNode>;
}) {
  const active = sheets.some(([key]) => key === selected) ? selected : sheets[0][0];
  return (
    <section className={styles.paymentWorkbook} aria-label={title}>
      <div className={styles.paymentSheets} role="tablist" aria-label={title + " sheets"}>
        {sheets.map(([key, label], index) => (
          <button key={key} type="button" role="tab" id={id + "-sheet-" + key} aria-selected={active === key} aria-controls={id + "-page-" + key} tabIndex={active === key ? 0 : -1} onClick={() => onSelect(key)} onKeyDown={event => {
            const next = event.key === "ArrowRight" ? (index + 1) % sheets.length : event.key === "ArrowLeft" ? (index + sheets.length - 1) % sheets.length : event.key === "Home" ? 0 : event.key === "End" ? sheets.length - 1 : -1;
            if (next < 0) return;
            event.preventDefault();
            onSelect(sheets[next][0]);
            document.getElementById(id + "-sheet-" + sheets[next][0])?.focus();
          }}>{label}</button>
        ))}
      </div>
      <div className={styles.paymentWorkbookBody}>
        {sheets.map(([key]) => <div key={key} role="tabpanel" id={id + "-page-" + key} aria-labelledby={id + "-sheet-" + key} hidden={active !== key}>{pages[key]}</div>)}
      </div>
    </section>
  );
}
