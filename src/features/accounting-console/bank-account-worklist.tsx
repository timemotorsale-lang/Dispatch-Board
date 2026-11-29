"use client";

import { useMemo, useState } from "react";
import { bankAccountWorklist, validWorklistMonth } from "@/lib/accounting-console/bank-account-worklist";
import { financialInstitutions } from "@/lib/accounting-console/bank-institutions";
import type { AccountingAccount, AccountingView } from "@/lib/accounting-console/types";
import styles from "./accounting-console.module.css";

type AccountRow = ReturnType<typeof bankAccountWorklist>[number];
type SaveLabel = (id: string, name: string, last4: string) => Promise<boolean>;

function AccountLabelEditor({ account, disabled, saveLabel }: { account: AccountingAccount; disabled: boolean; saveLabel: SaveLabel }) {
  const [name, setName] = useState(account.name);
  const [last4, setLast4] = useState(account.last4 ?? "");
  return <form className={styles.inlineForm} onSubmit={event => {
    event.preventDefault();
    void saveLabel(account.id, name, last4);
  }}>
    <label>Account nickname<input placeholder="Use a nickname, not an account number" required maxLength={120} value={name} onChange={event => setName(event.target.value)} /></label>
    {account.kind !== "CASH" && <label>Last four digits (optional)<input value={last4} inputMode="numeric" maxLength={4} pattern="[0-9]{4}" onChange={event => setLast4(event.target.value)} /></label>}
    <button type="submit" className={styles.button} disabled={disabled || (account.name === name.trim() && (account.last4 ?? "") === last4)}>Save account label</button>
  </form>;
}

const monthFormat = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const todayMonth = () => new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", timeZone: "America/Chicago" }).format(new Date());

export function BankAccountWorklist({ view, selectedMonth, setMonth, openRow, setup, canManage, disabled, saveLabel }: {
  view: AccountingView; selectedMonth: string; setMonth: (month: string) => void; openRow: (row: AccountRow, month: string) => void;
  setup: () => void; canManage: boolean; disabled: boolean; saveLabel: SaveLabel;
}) {
  const month = validWorklistMonth(selectedMonth);
  const currentMonth = todayMonth();
  const rows = useMemo(() => bankAccountWorklist(view, month, currentMonth), [view, month, currentMonth]);
  const [editId, setEdit] = useState("");
  return <section className={styles.panel} aria-label="Bank & card accounts">
    <div className={styles.rowHead}>
      <div><h2>Bank &amp; card accounts</h2><p>One row per account. See what needs attention before opening the statement or reconciliation.</p></div>
      {canManage && <button type="button" className={styles.button} onClick={setup}>Set up an account</button>}
    </div>
    <label className={styles.filter}>Statement month
      <input type="month" value={month} onChange={event => setMonth(event.target.value)} />
    </label>
    <p>Showing progress for {monthFormat.format(new Date(month + "-01T12:00:00Z"))}. A file import is not a live bank connection.</p>
    {!rows.length && <p>No accounts set up yet. {canManage ? "Add the first account to start importing." : "Ask an accounting manager to set one up."}</p>}
    <div className={styles.records}>
      {rows.map(row => {
        const { account, latest } = row;
        const institution = account.institution ? financialInstitutions[account.institution]?.name : null;
        const kind = account.kind === "CARD" ? "Credit card" : account.kind === "CASH" ? "Cash on hand" : "Bank";
        return <article className={styles.bankAccountRecord} key={account.id} aria-label={account.name}>
          <div className={styles.bankAccountRow}>
            <div>
              <h3>{account.name}</h3>
              <p>{kind}{institution && " · " + institution}{account.last4 && " · •••• " + account.last4}</p>
              {canManage && <button type="button" className={styles.bankEdit} aria-expanded={editId === account.id} onClick={() => setEdit(editId === account.id ? "" : account.id)}>{editId === account.id ? "Cancel edit" : "Edit account label"}</button>}
            </div>
            <div>
              <p><strong>{row.status}</strong></p>
              <p>{latest ? "File import · Latest statement " + latest.from + " through " + latest.to : "File import · No statement imported yet"}</p>
            </div>
            <button type="button" className={styles.button} disabled={disabled} onClick={() => openRow(row, month)}>{row.action}</button>
          </div>
          {editId === account.id && <AccountLabelEditor account={account} disabled={disabled} saveLabel={async (...args) => {
            const saved = await saveLabel(...args);
            if (saved) setEdit("");
            return saved;
          }} />}
        </article>;
      })}
    </div>
  </section>;
}
