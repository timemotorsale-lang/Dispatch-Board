"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { recallStatusLabel, specificationRecord, visibleSpecificationEntries } from "@/lib/inventory-intake-intelligence";
import type { NhtsaDecodeResult } from "@/server/vehicle-identification/nhtsa";
import type { NhtsaSafetyIntelligence } from "@/server/vehicle-identification/nhtsa-safety";
import styles from "./compact-inventory-intake.module.css";

type Props = { vin: string; year: string; make: string; model: string; vehicleId?: string; decode: NhtsaDecodeResult | null; snapshot?: unknown };
export function InventoryIntakeIntelligence({ vin, year, make, model, vehicleId, decode, snapshot }: Props) {
  const validVin = /^[A-HJ-NPR-Z0-9]{17}$/.test(vin);
  const key = JSON.stringify([vin, year, make, model, vehicleId]);
  const ready = validVin && /^\d{4}$/.test(year) && Boolean(make.trim() && model.trim());
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ key: string; value: NhtsaSafetyIntelligence | null } | null>(null);
  const [review, setReview] = useState<{ key: string; text: string } | null>(null);
  useEffect(() => {
    if (!ready) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      fetch("/api/service-intake/safety-intelligence", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ year: Number(year), make, model, vehicleId, refresh: refresh > 0 }), signal: abort.signal })
        .then(async response => { const body = await response.json(); if (!response.ok || !body.safetyIntelligence) throw new Error("Unavailable"); return body.safetyIntelligence as NhtsaSafetyIntelligence; })
        .then(value => { if (!abort.signal.aborted) setResult({ key, value }); })
        .catch(() => { if (!abort.signal.aborted) setResult({ key, value: null }); });
    }, 350);
    if (vehicleId) fetch(`/api/vehicles/${encodeURIComponent(vehicleId)}/intelligence-reviews`, { signal: abort.signal, cache: "no-store" }).then(async response => response.ok ? await response.json() : null).then(body => {
      if (!body || body.vehicleVin !== vin || abort.signal.aborted) return;
      const latest = body.rows?.find((row: { kind: string; priorVin?: boolean }) => row.kind === "RECALL_CHECK" && !row.priorVin);
      if (latest) setReview({ key, text: `${latest.status === "OPEN_REPORTED" ? "Open reported" : latest.status === "NOT_OPEN_REPORTED" ? "No open reported" : "Undetermined"} · recorded ${String(latest.createdAt).slice(0,10)}` });
    }).catch(() => {});
    return () => { clearTimeout(timer); abort.abort(); };
  }, [ready, key, year, make, model, vehicleId, vin, refresh]);
  const current = result?.key === key ? result : null;
  const safety = current?.value;
  const currentDecode = decode?.vin === vin && String(decode.decoded.modelYear) === year && decode.decoded.make.toUpperCase() === make.trim().toUpperCase() && decode.decoded.model.toUpperCase() === model.trim().toUpperCase() ? decode : null;
  const stored = specificationRecord(snapshot);
  const specs = visibleSpecificationEntries(currentDecode?.decoded ?? (stored.vin === vin ? stored.specifications : null));
  const recorded = review?.key === key ? review.text : "VIN unverified";
  const status = !ready ? "Enter VIN and vehicle details" : !current ? "Checking campaigns…" : recallStatusLabel(safety?.sources.recalls.status, safety?.coverage.recallCampaigns);
  return <div className={styles.intelligence} aria-label="Vehicle research">
    <details className={styles.optional}><summary>Vehicle specifications <span>{specs.length ? `${specs.length} details · ${currentDecode ? "NHTSA" : "Saved"}` : "VIN lookup"}</span></summary>
      {specs.length ? <><dl className={styles.specGrid}>{specs.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>{currentDecode?.warnings.map((warning, i) => <p key={i} className={styles.hint}>{warning}</p>)}<small>Manufacturer-reported data; confirm actual equipment. {currentDecode && "Retrieved " + currentDecode.retrievedAt.slice(0,10)}{vehicleId && currentDecode && " · Existing vehicle: use its safety record to reconcile specifications."}</small></> : <p className={styles.hint}>Decode the VIN to retrieve specifications.</p>}
    </details>
    <details className={styles.optional}><summary>Recall check <span role="status">{status}{ready ? " · " + recorded : ""}</span></summary>
      <p><strong>{review?.key === key ? review.text : "Open recall status: verify VIN"}</strong></p>
      {validVin && <a href={`https://www.nhtsa.gov/recalls?vin=${encodeURIComponent(vin)}`} target="_blank" rel="noreferrer">Check VIN at NHTSA ↗</a>}
      {vehicleId && <> · <Link href={`/vehicles/360/${encodeURIComponent(vehicleId)}?section=safety`} target="_blank">Vehicle safety record ↗</Link></>}
      {ready && <button className={styles.refreshResearch} type="button" onClick={() => { setResult(null); setReview(null); setRefresh(n => n + 1); }}>Refresh</button>}
      {safety?.recalls.map(recall => <details key={recall.campaignNumber} className={styles.recallItem}><summary>{recall.campaignNumber} · {recall.component}{recall.parkIt || recall.parkOutside ? " · Urgent safety advisory" : ""}</summary><p>{recall.summary}</p>{recall.remedy && <p>{recall.remedy}</p>}</details>)}
      {ready && current && <small>Model campaigns are not VIN-specific clearance.{safety?.sources.recalls.status === "STALE" ? " Source is stale." : ""}</small>}
    </details>
  </div>;
}
