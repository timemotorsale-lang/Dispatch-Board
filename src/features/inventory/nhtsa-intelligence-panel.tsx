"use client";

import { useState } from "react";
import type { NhtsaSafetyIntelligence } from "@/server/vehicle-identification/nhtsa-safety";
import type { NhtsaSourceState } from "@/server/vehicle-identification/nhtsa-source-cache";
import { IntelligenceReviewPanel, type SelectedCatalogLead } from "./nhtsa-intelligence-review-panel";
import styles from "./nhtsa-intelligence-panel.module.css";

export function sourceCount(count: number | null | undefined, status?: string) {
  if (count == null || status === "UNAVAILABLE" || status === "NOT_IMPORTED") return "Unavailable";
  return `${count}${status === "STALE" ? " (stale)" : ""}`;
}

export function NhtsaSourceLabel({ source }: { source?: NhtsaSourceState }) {
  if (!source || source.status === "UNAVAILABLE") return <span className={styles.warning}>Source unavailable</span>;
  return <span className={source.status === "STALE" ? styles.warning : styles.muted}>{source.status === "STALE" ? "Last available" : "Checked"} {source.retrievedAt ? new Date(source.retrievedAt).toLocaleString() : "—"}</span>;
}

export function NhtsaPublicCatalogPanel({ intelligence, vehicleId, caseId, expectedIdentity, onSavingChange }: { intelligence: NhtsaSafetyIntelligence; vehicleId?: string; caseId?: string; expectedIdentity?: { vin: string | null; version: number }; onSavingChange?: (saving: boolean) => void }) {
  const [selectedLead, setSelectedLead] = useState<SelectedCatalogLead>();
  const [variant, setVariant] = useState("");
  const [variantResult, setVariantResult] = useState<NhtsaSafetyIntelligence["catalog"] | null>(null);
  const [query, setQuery] = useState("");
  const [searchResult, setSearchResult] = useState<NhtsaSafetyIntelligence["catalog"] | null>(null);
  const [searched, setSearched] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const catalog = searchResult ?? variantResult ?? intelligence.catalog;
  if (!catalog) return null;
  const communications = catalog.manufacturerCommunications;
  const investigations = catalog.investigations;
  const canSearch = [communications.status, investigations.status].some(value => value === "AVAILABLE" || value === "STALE");
  const match = catalog.modelMatch;
  const appliedVariant = match?.status === "STAFF_CONFIRMED" ? match.variantId ?? undefined : undefined;
  async function search(value: string, selected = appliedVariant, changeVariant = false) {
    setBusy(true); setError(""); setSelectedLead(undefined);
    try {
      const response = await fetch("/api/service-intake/safety-intelligence", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...intelligence.model, vehicleId, search: value, catalogVariant: selected, expectedVerifiedVariant: match?.status === "VIN_CONFIGURATION" ? match.variantId : undefined }) });
      const result = await response.json();
      if (!response.ok || !result.safetyIntelligence?.catalog) throw new Error(result.error ?? "Catalog search unavailable. Try again.");
      if (changeVariant) { setVariantResult(result.safetyIntelligence.catalog); setSearchResult(null); setQuery(""); setSearched(""); }
      else { setSearchResult(result.safetyIntelligence.catalog); setSearched(value); }
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Catalog search unavailable."); }
    finally { setBusy(false); }
  }
  return <section className={styles.panel} aria-label="Manufacturer communications and defect investigations">
    <div className={styles.heading}><strong>Manufacturer intelligence</strong><a href="https://www.nhtsa.gov/nhtsa-datasets-and-apis" rel="noreferrer" target="_blank">Official source</a></div>
    {match?.status === "CONFIRM_VARIANT" && <div className={styles.variant}>
      <strong>Confirm vehicle configuration</strong><small>Different vehicle variants have different records. Check the VIN decode or vehicle documentation before selecting.</small>
      <div className={styles.search}><label><span>Vehicle variant</span><select value={variant} onChange={event => setVariant(event.target.value)} disabled={busy}><option value="">Select verified variant</option>{match.options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label><button type="button" disabled={!variant || busy} onClick={() => void search("", variant, true)}>Confirm &amp; search</button></div>
    </div>}
    {match && (match.status === "VIN_CONFIGURATION" || match.status === "STAFF_CONFIRMED") && <div className={styles.variant}><strong>Catalog model: {match.sourceModel}</strong><small>{match.evidence} · catalog search only; VIN applicability still requires verification.</small>{match.status === "STAFF_CONFIRMED" && <button type="button" disabled={busy} onClick={() => { setSelectedLead(undefined); setVariant(""); setVariantResult(null); setSearchResult(null); setQuery(""); setSearched(""); setError(""); }}>Change variant</button>}</div>}
    {canSearch && <div className={styles.search}><label><span>Search bulletin, campaign, component or symptom</span><input maxLength={200} value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); if (!busy) void search(query.trim()); } }} placeholder="Bulletin #, symptom, DTC" /></label><button disabled={busy} type="button" onClick={() => void search(query.trim())}>{busy ? "Searching…" : "Search"}</button>{searched && <button disabled={busy} type="button" onClick={() => { setQuery(""); setSearchResult(null); setSearched(""); setError(""); }}>Clear</button>}</div>}
    {error && <p role="alert" className={styles.warning}>{error}</p>}
    {searched && <small>Results for “{searched}”</small>}
    <details open={communications.items.length > 0}>
      <summary>Bulletins &amp; manufacturer notices <b>{sourceCount(communications.totalMatches, communications.status)}</b></summary>
      <p className={styles.muted}>{communications.coverage}{communications.sourceAsOf ? ` · Source as of ${communications.sourceAsOf}` : ""}{communications.importedAt ? ` · Imported ${new Date(communications.importedAt).toLocaleDateString()}` : ""}</p>
      {communications.truncated && <p className={styles.warning}>Showing {communications.items.length} matches. Search to narrow the result.</p>}
      {communications.items.map(item => <article key={item.id} className={styles.record}>
        <div className={styles.heading}><strong>{item.bulletinNumber || item.id}</strong><small>{item.publicationDate ?? "Date not supplied"}</small></div>
        <span>{[item.type, item.component, item.system].filter(Boolean).join(" · ")}</span>
        <details><summary>View summary</summary><p>{item.summary}</p></details>
        <a href={item.sourceUrl} rel="noreferrer" target="_blank">Verify applicability at source</a>{caseId && <button type="button" onClick={() => setSelectedLead({ reference:item.id, source:"COMMUNICATION", variant:appliedVariant, expectedModel:match?.sourceModel ?? intelligence.model.model.toUpperCase() })}>Select research lead</button>}
      </article>)}
      {!communications.items.length && <p>{communications.totalMatches === 0 ? match?.status === "CONFIRM_VARIANT" ? "No exact model records. Confirm the configuration to search the appropriate variant." : "No matching records in the imported dataset." : "Manufacturer data is not available. Search official NHTSA records."}</p>}
    </details>
    <details>
      <summary>Defect investigations <b>{sourceCount(investigations.totalMatches, investigations.status)}</b></summary>
      <p className={styles.muted}>{investigations.coverage}{investigations.sourceAsOf ? ` · Source as of ${investigations.sourceAsOf}` : ""}{investigations.importedAt ? ` · Imported ${new Date(investigations.importedAt).toLocaleDateString()}` : ""}</p>
      {investigations.truncated && <p className={styles.warning}>Showing {investigations.items.length} matches. Search to narrow the result.</p>}
      {investigations.items.map(item => <article key={item.id} className={styles.record}>
        <strong>{item.id} · {item.title || item.component}</strong><small>{item.openedDate ?? "Unknown opening date"}{item.closedDate ? ` · Closed ${item.closedDate}` : ""}</small>
        <details><summary>View summary</summary><p>{item.summary}</p></details><a href={item.sourceUrl} rel="noreferrer" target="_blank">Official investigation</a>{caseId && <button type="button" onClick={() => setSelectedLead({ reference:item.id, source:"INVESTIGATION", variant:appliedVariant, expectedModel:match?.sourceModel ?? intelligence.model.model.toUpperCase() })}>Select research lead</button>}
      </article>)}
      {!investigations.items.length && <p>{investigations.totalMatches === 0 ? match?.status === "CONFIRM_VARIANT" ? "No exact model records. Confirm the configuration to search the appropriate variant." : "No matching records in the imported dataset." : "Investigation data is unavailable."}</p>}
    </details>
    {caseId && vehicleId && <IntelligenceReviewPanel key={selectedLead ? `${selectedLead.source}-${selectedLead.reference}-${selectedLead.expectedModel}` : "history"} vehicleId={vehicleId} caseId={caseId} selected={selectedLead} expectedIdentity={expectedIdentity} onSavingChange={onSavingChange} />}
    <small className={styles.muted}>Model-level records are research leads, not a diagnosis, VIN eligibility or warranty confirmation.</small>
  </section>;
}

export function NhtsaComplaintPatterns({ intelligence }: { intelligence: NhtsaSafetyIntelligence }) {
  const total = intelligence.coverage?.complaintReports;
  const omitted = intelligence.coverage?.omittedComplaintReports ?? 0;
  return <section className={styles.panel} aria-label="Reported complaint patterns">
    <div className={styles.heading}><strong>Reported complaints</strong><b>{sourceCount(total, intelligence.sources?.complaints.status)}</b></div>
    <NhtsaSourceLabel source={intelligence.sources?.complaints} />
    {total != null && total > 0 && intelligence.complaints.map(item => <details key={item.component} className={styles.pattern}>
      <summary><span>{item.component}</span><b>{item.count}</b></summary>
      <div className={styles.track} aria-hidden="true"><span style={{ width: `${item.count / total * 100}%` }} /></div>
      {item.sampleSummaries.map((sample, index) => <p key={index}>{sample}</p>)}
    </details>)}
    {omitted > 0 && <small>Other groups: {omitted} reports</small>}
    {total === 0 && <p>No reports returned by the source.</p>}
    <small className={styles.muted}>Reported experiences, not verified diagnoses or failure rates.</small>
  </section>;
}
