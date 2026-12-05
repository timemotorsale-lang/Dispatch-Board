"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { MAX_INVENTORY_ACTIVATION_ROWS } from "@/lib/inventory-transfer";
import type { getInventoryImportBatch } from "@/server/inventory-transfer/import-batches";
import styles from "./inventory-transfer-workspace.module.css";

type Batch = Awaited<ReturnType<typeof getInventoryImportBatch>>;
type Result = { row: number; added: boolean; message: string };

export function InventoryImportBatch({ batch }: { batch: Batch }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Record<number, string>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const [filter, setFilter] = useState<"all" | "eligible">("all");
  const size = Object.keys(selected).length;
  const eligible = batch.rows.filter(row => row.state === "ELIGIBLE").length;
  const inInventory = batch.rows.filter(row => row.state === "IN_INVENTORY").length;
  const stateLabels = { ELIGIBLE: "Eligible", IN_INVENTORY: "In inventory", PRIOR_CYCLE: "Prior cycle", REPEATED: "Repeated row", UNAVAILABLE: "Not eligible" };
  const batchDate = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Chicago" }).format(new Date(batch.date));

  function toggle(row: number, include: boolean) {
    setConfirmed(false);
    setSelected(current => {
      const next = { ...current };
      if (include) next[row] = "";
      else delete next[row];
      return next;
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!size || !confirmed || busy || batch.blocked) return;
    setBusy(true);
    setError("");
    setResults([]);
    try {
      const rows = Object.entries(selected).map(([row, value]) => ({ row: Number(row), financialAcquiredAt: new Date(value).toISOString() }));
      const response = await fetch("/api/vehicles/transfers", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "activate-imported-inventory", batchId: batch.id, rows, confirmed: true }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Could not add selected vehicles.");
      setResults(body.results);
      setSelected({});
      setConfirmed(false);
      router.refresh();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Could not add selected vehicles.");
    } finally {
      setBusy(false);
    }
  }

  return <section className={styles.workspace}>
    <div className={styles.heading}>
      <div><h1>Imported vehicles</h1><span>{batch.location} · {batchDate} CT</span></div>
      <Link href="/vehicles/import-export?mode=import&history=1">Spreadsheet import history</Link>
    </div>
    <p>{batch.rows.length} source rows · {eligible} eligible to add · {inInventory} already in inventory</p>
    <p>Only select vehicles the dealership owns and currently holds at {batch.location}. Enter the actual acquisition date and time for each vehicle. Adding a vehicle opens an inventory cycle and assigns it to you. It does not approve the acquisition, record a cost, or mark the vehicle ready for sale.</p>
    {batch.blocked && <div className={styles.error} role="status">
      <p>Inventory changes are unavailable. {batch.blocked}</p>
      <Link href="/settings/vehicle-operations" target="_blank" rel="noopener noreferrer">Vehicle Operations settings (opens in a new tab)</Link>
    </div>}
    <form onSubmit={submit}>
      <div className={styles.toolbar}>
        <button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>All rows</button>
        <button type="button" aria-pressed={filter === "eligible"} onClick={() => setFilter("eligible")}>Eligible to add</button>
        <Link href="/vehicles/inventory/units">Open Active Inventory List</Link>
      </div>
      <div className={styles.tableScroll}>
        <table>
          <caption className={styles.srOnly}>Imported vehicles and inventory status</caption>
          <thead><tr><th scope="col">Select</th><th scope="col">Row</th><th scope="col">Vehicle</th><th scope="col">Import result</th><th scope="col">Inventory status</th><th scope="col">Acquisition date and time</th></tr></thead>
          <tbody>{batch.rows.filter(row => filter === "all" || row.state === "ELIGIBLE").map(row => {
            const checked = row.row in selected;
            return <tr key={row.row}>
              <td>{row.state === "ELIGIBLE" && !batch.blocked ? <input type="checkbox" aria-label={"Select row " + row.row} disabled={busy || (!checked && size >= MAX_INVENTORY_ACTIVATION_ROWS)} checked={checked} onChange={event => toggle(row.row, event.target.checked)} /> : "—"}</td>
              <td>{row.row}</td>
              <td>{row.vehicleId ? <Link href={"/vehicles/registry?vehicleId=" + encodeURIComponent(row.vehicleId)}>{row.label}</Link> : row.label}</td>
              <td>{row.importStatus}</td>
              <td><strong>{stateLabels[row.state]}</strong><div>{row.message}</div>
                {row.inventoryUnitId && <Link href={"/vehicles/inventory/units?inventoryUnitId=" + encodeURIComponent(row.inventoryUnitId)}>View inventory unit</Link>}
              </td>
              <td>{checked ? <input type="datetime-local" aria-label={"Acquisition date and time for row " + row.row} required value={selected[row.row]} disabled={busy} onChange={event => {
                setSelected(current => ({ ...current, [row.row]: event.target.value }));
                setConfirmed(false);
              }} /> : "—"}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      {!batch.blocked && eligible > 0 && <div className={styles.confirm}>
        <p>{size} selected · Up to {MAX_INVENTORY_ACTIVATION_ROWS} per submission · Use your local time</p>
        <label><input type="checkbox" disabled={!size || busy} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I verified ownership, location, and acquisition dates for all selected vehicles.</label>
        <button type="submit" className={styles.primary} disabled={!size || !confirmed || busy}>{busy ? "Adding vehicles…" : "Add selected to Active Inventory"}</button>
      </div>}
    </form>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {results.length > 0 && <div className={styles.success} role="status">
      <strong>{results.filter(row => row.added).length} added · {results.filter(row => !row.added).length} not added</strong>
      <ul>{results.map(row => <li key={row.row}>Row {row.row} — {row.message}</li>)}</ul>
    </div>}
  </section>;
}
