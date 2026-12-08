"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronLeft, ChevronRight, Clock, RefreshCw, Search } from "lucide-react";
import styles from "./inventory-transfer-workspace.module.css";

const destinations = {
  website: { label: "Time Motor Sales website", detail: "Website-compatible JSON", action: "Website feed" },
  partner: { label: "Application importer", detail: "Standard listing CSV via authenticated HTTPS", action: "Importer feed" },
  google: { label: "Google vehicle listings", detail: "Requires Google partner onboarding and its feed specification.", action: "Google" },
  meta: { label: "Facebook / Meta", detail: "Requires a supported catalog or publishing connection. No Facebook posts are sent here.", action: "Facebook / Meta" },
};
type Destination = keyof typeof destinations;
type Run = { id: string; date: string; count: number; excluded: number | null; withdrawn: boolean; withdrawToken: string | null };
type Connection = { state: string; releasedAt: string | null; delivery: { at: string; count: number } | null };
type FeedPreview = {
  configured: boolean; enabled: boolean; withdrawToken: string | null; ready: number; excluded: number; available: number; released: number; previewToken: string;
  rows: { id: string; vehicleId: string; vehicle: string; stock: string; stage: string; reasons: string[]; price?: number; state: string }[];
};
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const centralTime = new Intl.DateTimeFormat("en-US", { dateStyle: "short", timeStyle: "short", timeZone: "America/Chicago" });

export function InventoryPublishingPanel({ request, onBusyChange, initialDestination = "website", initialView = "readiness" }: { request: (action: string, values: object) => Promise<Response>; onBusyChange: (busy: boolean) => void; initialDestination?: "website" | "partner" | "google" | "meta"; initialView?: "readiness" | "history" }) {
  const [channel, setChannel] = useState<Destination>(initialDestination);
  const [view, setView] = useState<"readiness" | "history" | "connection">(initialView);
  const [preview, setPreview] = useState<FeedPreview>();
  const [connection, setConnection] = useState<Connection>();
  const [runs, setRuns] = useState<Run[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<"publish-feed" | "withdraw-feed">();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const connectedType = channel === "website" || channel === "partner";
  const destination = destinations[channel];
  const filtered = preview?.rows.filter(row => (!status || row.state === status) && `${row.vehicle} ${row.stock}`.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const pages = Math.max(1, Math.ceil(filtered.length / 25));
  async function perform(work: () => Promise<void>) {
    setBusy(true); onBusyChange(true); setError(""); setNotice("");
    try { await work(); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to complete the feed action."); }
    finally { setBusy(false); onBusyChange(false); }
  }
  function changeChannel(next: Destination) {
    setChannel(next); setPreview(undefined); setRuns(undefined); setConnection(undefined); setConfirm(undefined); setView("readiness");
    setQuery(""); setStatus(""); setPage(1); setError(""); setNotice("");
  }
  async function load() {
    setPreview(undefined); setConfirm(undefined); setPage(1);
    setPreview(await (await request("preview-feed", { channel })).json());
  }
  function loadHistory() {
    setView("history"); setConfirm(undefined);
    return perform(async () => { setRuns(undefined); setRuns(await (await request("feed-history", { channel })).json()); });
  }
  function checkConnection() {
    setView("connection"); setConfirm(undefined);
    return perform(async () => {
      setConnection(undefined);
      setConnection(await (await request("feed-connection", { channel })).json());
    });
  }
  async function submit() {
    if (!confirm) return;
    const action = confirm;
    const token = action === "withdraw-feed" ? (preview?.withdrawToken ?? runs?.[0]?.withdrawToken) : preview?.previewToken;
    if (!token) return;
    setConfirm(undefined); setPreview(undefined);
    const result = await (await request(action, { channel, previewToken: token, confirmed: true })).json();
    if (view === "history") setRuns(await (await request("feed-history", { channel })).json());
    setNotice(action === "publish-feed" ? `${result.count} listings released to the feed. External receipt has not been verified.` : "Feed withdrawn. The next feed request will contain no listings.");
  }

  return <div aria-busy={busy}>
    <div className={styles.channelPicker}>
      {(Object.keys(destinations) as Destination[]).map(key => <button key={key} disabled={busy} aria-pressed={key === channel} onClick={() => changeChannel(key)}>{destinations[key].action}</button>)}
    </div>
    <header className={styles.sectionHeading}><h2>{destination.label}</h2><span className={styles.badge}>{!connectedType ? "Not connected" : preview ? preview.configured ? "Feed endpoint enabled" : "Setup required" : "Authenticated pull feed"}</span></header>
    <p className={styles.meta}>{destination.detail}</p>
    {connectedType && <>
      <nav className={styles.toolbar} aria-label="Publishing tools">
        <button aria-pressed={view === "readiness"} disabled={busy} onClick={() => { setView("readiness"); setError(""); setNotice(""); }}>Vehicle readiness</button>
        <button aria-pressed={view === "history"} disabled={busy} onClick={() => void loadHistory()}><Clock size={16} />Run history</button>
        <button aria-pressed={view === "connection"} disabled={busy} onClick={() => void checkConnection()}>Connection &amp; delivery</button>
      </nav>
      {view === "connection" && <section className={styles.band}><h3>Connection and receiver activity</h3>
        {connection && <dl className={styles.feedSummary}>
          <div><dt>Feed status</dt><dd>{connection.state}</dd></div>
          <div><dt>Latest staff action</dt><dd>{connection.releasedAt ? centralTime.format(new Date(connection.releasedAt)) + " CT" : "None"}</dd></div>
          <div><dt>Observed pull for this release</dt><dd>{connection.delivery ? centralTime.format(new Date(connection.delivery.at)) + " CT · " + connection.delivery.count + " listings" : "None observed"}</dd></div>
        </dl>}
        <p>A pull means Dispatch Board prepared a response to an authenticated request. It does not confirm the receiver accepted or published the listings.</p>
        <button disabled={busy} onClick={() => void checkConnection()}>Refresh connection status</button>
        <h3>Connect the receiving application</h3><p>Ask your administrator to set the destination key on Dispatch Board and give the receiving application its own credential. The receiver must send the key as an Authorization bearer header. Do not paste credentials into the feed URL.</p><p>Endpoint path <code>/api/inventory-feeds/{channel}</code></p><p className={styles.meta}>{channel === "website" ? "Use this path in the dealership website’s live feed configuration." : "The receiving importer must support authenticated HTTPS CSV pulls and map the listing headers. An administrator must also configure the HTTPS origin that serves the public listing photos. This is not a provider-specific schema."}</p></section>}
      {view === "history" && <section>
        {!runs && <button disabled={busy} onClick={() => void loadHistory()}>Load run history</button>}
        {runs?.length ? <div className={styles.tableScroll}><table><caption className={styles.srOnly}>Destination feed runs</caption><thead><tr><th>Date (CT)</th><th>Feed action</th><th>Released</th><th>Excluded</th></tr></thead><tbody>{runs.map(run => <tr key={run.id}><td>{centralTime.format(new Date(run.date))}</td><td>{run.withdrawn ? "Withdrawn" : "Released to feed"}</td><td>{run.count}</td><td>{run.excluded ?? "—"}</td></tr>)}</tbody></table></div> : runs ? <p>No feed releases yet.</p> : null}
                {runs?.[0]?.withdrawToken && <div className={styles.toolbar}><button disabled={busy} onClick={() => setConfirm("withdraw-feed")}>Withdraw latest release</button></div>}
        {confirm === "withdraw-feed" && <div className={styles.confirm}><p>Replace the current release with an empty inventory?</p><button className={styles.primary} disabled={busy} onClick={() => void perform(submit)}>Confirm withdrawal</button><button disabled={busy} onClick={() => setConfirm(undefined)}>Cancel</button></div>}
        <p className={styles.meta}>History shows Dispatch Board releases, not listing acceptance by the receiving site.</p>
      </section>}
      {view === "readiness" && <>
        <div className={styles.toolbar}><button className={styles.primary} disabled={busy} onClick={() => void perform(load)}><RefreshCw size={16} />{preview ? "Refresh readiness" : "Check readiness"}</button><span>1. Check inventory · 2. Review exclusions · 3. Publish feed</span></div>
        {preview && <>
          <div className={styles.feedSummary}><span><strong>{preview.ready}</strong> eligible</span><span><strong>{preview.excluded}</strong> excluded</span><span><strong>{preview.available}</strong> in current feed</span>{preview.released > preview.available && <span><strong>{preview.released - preview.available}</strong> withheld since last release or disabled</span>}</div>
          <div className={styles.toolbar}>
            <label>Search vehicle or stock<input type="search" value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} /></label>
            <label>Feed status<select value={status} onChange={event => { setStatus(event.target.value); setPage(1); }}><option value="">All</option><option>In feed</option><option>Ready for review</option><option>Excluded</option></select></label>
            <button type="button" className={styles.primary} disabled={busy || !preview.configured || !preview.enabled || !preview.ready} onClick={() => setConfirm("publish-feed")}>Publish feed</button>
            {preview.released > 0 && <button type="button" disabled={busy} onClick={() => setConfirm("withdraw-feed")}>Withdraw feed</button>}
          </div>
          {!preview.configured && <p role="status">Destination setup is incomplete. You can review readiness now. Ask an administrator to complete setup under Connection &amp; delivery before publishing.</p>}
          {!preview.enabled && <p role="status">Retail Inventory rollout does not allow this account to publish across all dealership locations.</p>}
          {confirm && <div className={styles.confirm}>
            <p>{confirm === "publish-feed" ? `Replace the destination feed with all ${preview.ready} eligible listings from this review? Table filters do not change feed contents.` : "Replace the destination feed with an empty inventory? The receiver must pull the feed to see this change."}</p>
            <button className={styles.primary} disabled={busy} onClick={() => void perform(submit)}>{confirm === "publish-feed" ? "Confirm publish" : "Confirm withdrawal"}</button>
            <button disabled={busy} onClick={() => setConfirm(undefined)}>Cancel</button>
          </div>}
          {filtered.length > 0 ? <><div className={styles.tableScroll}><table><caption className={styles.srOnly}>Vehicles and listing readiness</caption><thead><tr><th>Vehicle</th><th>Stock</th><th>Inventory stage</th><th>Approved price</th><th>Status</th><th>What needs attention</th></tr></thead><tbody>{filtered.slice((page - 1) * 25, page * 25).map(row => <tr key={row.id}><td><Link href={`/vehicles/${encodeURIComponent(row.vehicleId)}/inventory-planning?view=lifecycle`}>{row.vehicle}</Link></td><td>{row.stock}</td><td>{row.stage.replaceAll("_", " ").toLowerCase()}</td><td>{row.price === undefined ? "—" : money.format(row.price)}</td><td><span className={styles.status} data-status={row.reasons.length ? "REVIEW" : "READY"}>{row.state}</span></td><td>{row.reasons.join(" · ") || "No blockers"}</td></tr>)}</tbody></table></div><div className={styles.pagination}><span>{filtered.length} results · page {page} of {pages}</span><button aria-label="Previous readiness page" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button><button aria-label="Next readiness page" disabled={page >= pages} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button></div></> : <p className={styles.empty}><Search size={14} /> No matching inventory.</p>}
        </>}
      </>}
    </>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {notice && <p role="status" className={styles.success}>{notice}</p>}
    {busy && <p role="status" className={styles.progress}>Working…</p>}
  </div>;
}
