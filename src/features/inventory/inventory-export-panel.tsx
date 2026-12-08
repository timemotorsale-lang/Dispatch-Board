import { useState } from "react";
import { FileDown, Search } from "lucide-react";
import { exportFormats, exportStages, inventoryExportProfiles } from "@/lib/inventory-export";
import { EXPORT_FIELDS, MAX_CSV_BYTES } from "@/lib/inventory-transfer";
import { InventoryTransferPresets } from "./inventory-transfer-presets";
import styles from "./inventory-transfer-workspace.module.css";

type Preview = { headers: string[]; rows: (string | number | null)[][]; total: number; previewToken: string };
type Location = { id: string; name: string; code: string };
export type Destination = "applications" | "website" | "google" | "meta";

export function InventoryExportPanel({ locations, destination, onDestinationChange, onBusyChange, request, download }: {
  locations: Location[];
  destination: Destination;
  onDestinationChange: (destination: Destination) => void;
  onBusyChange: (busy: boolean) => void;
  request: (action: string, values: object) => Promise<Response>;
  download: (blob: Blob, name: string) => void;
}) {
  const [locationId, setLocationId] = useState(locations.length === 1 ? locations[0].id : "");
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"open" | "closed" | "all">("open");
  const [stage, setStage] = useState("");
  const [profile, setProfile] = useState("inventory");
  const [columns, setColumns] = useState<string[]>([...inventoryExportProfiles[0].columns]);
  const [format, setFormat] = useState<keyof typeof exportFormats>("csv");
  const [aliases, setAliases] = useState<Record<string, string>>({});
  const [snapshot, setSnapshot] = useState("");
  const [filename, setFilename] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const website = destination === "website";
  const configured = destination === "applications" || website;
  const values = website ? { locationId, snapshot } : { locationId, query, columns, format, stage, scope, aliases: Object.fromEntries(columns.filter(key => aliases[key]).map(key => [key, aliases[key]])) };

  function invalidate() { setPreview(null); setError(""); setNotice(""); }
  async function run(label: string, action: () => Promise<void>) {
    setBusy(label); onBusyChange(true); setError(""); setNotice("");
    try { await action(); } catch (failure) {
      setPreview(null);
      setError(failure instanceof Error ? failure.message : "Export failed. Please retry.");
    } finally { setBusy(""); onBusyChange(false); }
  }
  function selectDestination(next: Destination) {
    onDestinationChange(next); invalidate();
    const url = new URL(window.location.href);
    url.searchParams.set("destination", next);
    window.history.replaceState(null, "", url);
  }
  function chooseProfile(id: string) {
    setProfile(id); invalidate();
    const next = inventoryExportProfiles.find(item => item.id === id);
    if (next) { setColumns([...next.columns]); setAliases({}); }
  }
  async function chooseSnapshot(file?: File) {
    invalidate(); setSnapshot(""); setFilename("");
    if (!file) return;
    setBusy("Reading file"); onBusyChange(true);
    try {
      if (file.size > MAX_CSV_BYTES) throw new Error("Choose a JSON snapshot no larger than 2 MB.");
      setSnapshot(await file.text()); setFilename(file.name);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not read the snapshot."); }
    finally { setBusy(""); onBusyChange(false); }
  }

  return <div aria-busy={!!busy}>
    <fieldset disabled={!!busy} className={styles.fields}>
      <label>Destination<select value={destination} onChange={event => selectDestination(event.target.value as Destination)}>
        <option value="applications">Spreadsheet or another application</option>
        <option value="website">Time Motor Sales website</option>
        <option value="google">Google vehicle listings</option>
        <option value="meta">Facebook / Meta</option>
      </select></label>
      {configured && <label>{website ? "Location for audit record" : "Location"}<select value={locationId} onChange={event => { setLocationId(event.target.value); invalidate(); }}>
        <option value="">Select location</option>
        {locations.map(location => <option key={location.id} value={location.id}>{location.name} ({location.code})</option>)}
      </select></label>}
    </fieldset>
    {!configured && <p role="status" className={styles.empty}>
      <strong>Not connected.</strong> {destination === "google" ? "Set up the dealership's Google vehicle listings feed and confirm its delivery requirements before sending inventory." : "Confirm the dealership's Meta vehicle catalog and approved feed format before sending inventory."} The internal inventory export is not a public listing feed.
    </p>}
    {configured && (website ? <div className={styles.band}>
      <h3>Website feed review</h3>
      <p>Choose a separately approved public inventory snapshot. This checks the file and builds a website JSON download. It does not approve vehicles, pull internal inventory, or publish anything.</p>
      <div className={styles.toolbar}><label className={styles.upload}>Choose approved snapshot<input aria-label="Choose approved snapshot" type="file" accept=".json,application/json" disabled={!!busy} onChange={event => { void chooseSnapshot(event.target.files?.[0]); event.target.value = ""; }} /></label><span>{filename || "No file selected"}</span></div>
    </div> : <>
      <p className={styles.meta}>Exports inventory at the selected location. Public listing feeds are managed separately. Use this for internal reporting or an application that accepts a mapped file.</p>
      <fieldset disabled={!!busy} className={styles.fields}>
        <label>Export profile<select value={profile} onChange={event => chooseProfile(event.target.value)}>
          {inventoryExportProfiles.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          <option value="custom">Custom columns</option>
        </select></label>
        <label>File format<select value={format} onChange={event => { setFormat(event.target.value as keyof typeof exportFormats); invalidate(); }}>
          {Object.entries(exportFormats).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
        </select></label>
        <label>VIN, stock, make or model<input value={query} maxLength={100} onChange={event => { setQuery(event.target.value); invalidate(); }} /></label>
        <label>Inventory scope<select value={scope} onChange={event => { setScope(event.target.value as typeof scope); invalidate(); }}>
          <option value="open">Open inventory</option><option value="closed">Closed inventory cycles</option><option value="all">Open and closed cycles</option>
        </select></label>
        <label>Inventory stage<select value={stage} onChange={event => { setStage(event.target.value); invalidate(); }}>
          <option value="">Any stage</option>{exportStages.map(value => <option key={value} value={value}>{value.toLowerCase().replaceAll("_", " ").replace(/^./, char => char.toUpperCase())}</option>)}
        </select></label>
      </fieldset>
      <InventoryTransferPresets key={locationId} kind="export" locationId={locationId} disabled={!!busy} canSave={!!columns.length} values={values} request={request}
        onBusyChange={active => { setBusy(active ? "Working on export setups" : ""); onBusyChange(active); }} onApply={preset => {
          if (preset.kind !== "export") return;
          setProfile("custom"); setColumns(preset.columns); setAliases(preset.aliases);
          setFormat(preset.format); setStage(preset.stage); setScope(preset.scope); invalidate();
        }} />
      <details className={styles.band}>
        <summary>Customize columns and headings ({columns.length})</summary>
        <fieldset disabled={!!busy} className={styles.mapping}>
          {EXPORT_FIELDS.map(([key, label]) => <div key={key} className={styles.exportColumn}>
            <label><input type="checkbox" checked={columns.includes(key)} onChange={event => {
              setColumns(event.target.checked ? [...columns, key] : columns.filter(value => value !== key)); setProfile("custom"); invalidate();
            }} />{label}</label>
            {columns.includes(key) && <input aria-label={`Heading for ${label}`} placeholder={format === "json" ? key : label} value={aliases[key] ?? ""} maxLength={64} onChange={event => {
              setAliases({ ...aliases, [key]: event.target.value }); setProfile("custom"); invalidate();
            }} />}
          </div>)}
        </fieldset>
      </details>
    </>)}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {notice && <p role="status" className={styles.success}>{notice}</p>}
    {configured && <div className={styles.toolbar}>
      <button disabled={!!busy || !locationId || (website ? !snapshot : !columns.length)} onClick={() => void run("Loading preview", async () => {
        setPreview(await (await request(website ? "preview-website-feed" : "preview-export", values)).json());
      })}><Search size={16} />Preview</button>
      <button className={styles.primary} disabled={!!busy || !preview?.total} onClick={() => void run("Preparing download", async () => {
        const response = await request(website ? "download-website-feed" : "export", { ...values, previewToken: preview?.previewToken });
        download(await response.blob(), website ? "website-feed-review.json" : `inventory-${new Date().toISOString().slice(0, 10)}.${format}`);
        setNotice(website ? "Website review file downloaded. Nothing was published." : "Inventory file downloaded. Nothing was sent to another application.");
      })}><FileDown size={16} />Download {website ? "website JSON" : format.toUpperCase()}</button>
      {preview && <span>{preview.total} {website ? "approved listings" : "matching inventory cycles"}{preview.total > 25 && " · first 25 shown"}</span>}
    </div>}
    {busy && <p role="status" className={styles.progress}>{busy}…</p>}
    {preview && (preview.total ? <div className={styles.tableScroll} role="region" aria-label="Export preview" tabIndex={0}>
      <table><caption className={styles.srOnly}>Export preview</caption><thead><tr>{preview.headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead><tbody>
        {preview.rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column}>{cell === "" || cell == null ? "—" : cell}</td>)}</tr>)}
      </tbody></table>
    </div> : <p className={styles.empty}>No matching inventory vehicles.</p>)}
  </div>;
}
