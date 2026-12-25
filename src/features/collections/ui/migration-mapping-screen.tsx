"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import type { getMigrationMappingProfiles, saveMigrationMapping } from "@/server/migration/mapping-versions";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getMigrationMappingProfiles>>;
type Profile = Data["profiles"][number];
type Version = NonNullable<Profile["active"]>;
type SaveResult = Awaited<ReturnType<typeof saveMigrationMapping>>;
const fieldLabel = (field: string) => field.replace(/([A-Z])/g, " $1").replace(/^./, char => char.toUpperCase());
const formatDate = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" }).format(new Date(date));

function ProfileEditor({ profile, historyLimit }: { profile: Profile; historyLimit: number }) {
  const [active, setActive] = useState(profile.active);
  const [versions, setVersions] = useState(profile.versions);
  const [mapping, setMapping] = useState<Record<string, string>>(profile.active?.columnMap ?? {});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState<number | null>(null);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setMessage(""); setError("");
    try {
      const response = await fetch("/api/collections/migration-mappings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        profile: profile.kind, expectedVersion: active?.version ?? 0,
        columnMap: Object.fromEntries(Object.entries(mapping).filter(([, value]) => value.trim()).map(([field, value]) => [field, value.trim()])), reason
      }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Mapping could not be saved.");
      const saved = (result as SaveResult).mapping;
      setActive(saved); setMapping(saved.columnMap); setVersions(old => [saved, ...old.filter(v => v.id !== saved.id)].slice(0, historyLimit));
      setReason(""); setCopied(null); setMessage(`Company mapping version ${saved.version} saved. Select it when reviewing the source file.`);
    } catch (err) { setError(err instanceof Error ? err.message : "Mapping could not be saved."); }
    finally { setBusy(false); }
  }
  function copyVersion(version: Version) {
    setMapping(version.columnMap); setCopied(version.version); setReason(""); setMessage(""); setError("");
  }
  return <>
    <section className={styles.panel}>
      <div className={styles.header}><div><h2>{profile.label}</h2><span className={styles.muted}>{active ? `Active company mapping · v${active.version}` : "Standard headers · no saved mapping"}</span></div><Link className={styles.button} href="/collections/migration-readiness">Open source review</Link></div>
      <form onSubmit={e => void save(e)}>
        <fieldset disabled={busy}>
          <div className={styles.actions}><button type="button" onClick={() => { setMapping({}); setCopied(null); setMessage(""); setError(""); }}>Clear overrides</button><button type="button" onClick={() => { setMapping(active?.columnMap ?? {}); setCopied(null); setMessage(""); setError(""); }}>Reset editor</button></div>
          {copied !== null && <p className={styles.notice}>Copied version {copied} into the editor. Save a new version to activate these settings.</p>}
          <div className={styles.tableWrap}><table className={styles.table}>
            <thead><tr><th>Canonical field</th><th>Accepted standard headers</th><th>Exact source header override</th></tr></thead>
            <tbody>{profile.fields.map(field => <tr key={field.field}><td><strong>{fieldLabel(field.field)}</strong>{field.required && <><br/><small>Required</small></>}</td><td>{field.columns.join(" / ")}</td><td><input aria-label={`Source header for ${fieldLabel(field.field)}`} value={mapping[field.field] ?? ""} placeholder="Auto-detect standard header" maxLength={150} onChange={e => setMapping(old => ({ ...old, [field.field]: e.target.value }))}/></td></tr>)}</tbody>
          </table></div>
          <label>Change reason<input value={reason} onChange={e => setReason(e.target.value)} placeholder="Report header change or mapping correction" required minLength={5} maxLength={500}/></label>
          <div className={styles.actions}><button type="submit" className={styles.primary} disabled={reason.trim().length < 5}>{busy ? "Saving..." : "Save new version"}</button></div>
        </fieldset>
      </form>
      {message && <p className={styles.notice} role="status">{message}</p>}
      {error && <p className={styles.error} role="alert">{error} <button type="button" onClick={() => window.location.reload()}>Refresh</button></p>}
    </section>
    <section className={styles.panel}>
      <h2>Version history</h2>
      <p className={styles.muted}>Latest {historyLimit} versions are visible. Prior versions remain immutable; restore settings by copying them into a new version.</p>
      {versions.length ? <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Version</th><th>Created</th><th>Change reason</th><th>Overrides</th><th>Action</th></tr></thead>
        <tbody>{versions.map(version => <tr key={version.id}><td>v{version.version}{version.id === active?.id ? " · Active" : ""}</td><td>{formatDate(version.createdAt)}<br/><small>Staff {version.createdById}</small></td><td>{version.reason}</td><td>{Object.keys(version.columnMap).length ? <details><summary>{Object.keys(version.columnMap).length} mapped</summary>{Object.entries(version.columnMap).map(([field, header]) => <p key={field}>{fieldLabel(field)}: {header}</p>)}</details> : "Standard headers"}</td><td><button type="button" disabled={busy || version.id === active?.id} onClick={() => copyVersion(version)}>Copy to editor</button></td></tr>)}</tbody>
      </table></div> : <p>No saved versions for this profile.</p>}
    </section>
  </>;
}

export function MigrationMappingScreen({ data }: { data: Data }) {
  const [kind, setKind] = useState(data.profiles[0].kind);
  // Keep editors mounted so a staff member can switch profiles without losing drafts.
  return <>
    <div className={styles.modeBanner}>Mappings apply only to source-history comparisons. They do not import financial records, change balances, alter validation, or approve cutover.</div>
    <nav aria-label="Mapping profiles" className={styles.tabbar}>{data.profiles.map(profile => <button type="button" key={profile.kind} aria-pressed={profile.kind === kind} aria-current={profile.kind === kind ? "page" : undefined} onClick={() => setKind(profile.kind)}>{profile.label}</button>)}</nav>
    {data.profiles.map(profile => <div key={profile.kind} hidden={profile.kind !== kind}><ProfileEditor profile={profile} historyLimit={data.historyLimit}/></div>)}
  </>;
}
