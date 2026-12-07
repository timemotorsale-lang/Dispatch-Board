"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowDownToLine, ArrowUpFromLine, Check, ChevronLeft, ChevronRight, FileDown, LayoutGrid, Search, Upload, X } from "lucide-react";
import { IMPORT_FIELDS, decodeInventorySpreadsheetText, inventoryCsv, MAX_CSV_BYTES, MAX_IMPORT_ROWS, MAX_INVENTORY_SOURCE_COLUMNS, parseInventorySpreadsheet, suggestMapping, type ImportPreview, type InventoryDelimiter, type Mapping, type TransferRow, type WorkbookInspection } from "@/lib/inventory-transfer";
import { applyImportTransferPreset } from "@/lib/inventory-transfer-presets";
import { InventoryTransferOverview } from "./inventory-transfer-overview";
import { InventoryTransferPresets } from "./inventory-transfer-presets";
import styles from "./inventory-transfer-workspace.module.css";
import { InventoryExportPanel, type Destination } from "./inventory-export-panel";
import { InventoryPublishingPanel } from "./inventory-publishing-panel";
import { PurchaseDocumentImport } from "./purchase-document-import";

export function InventoryImportPausedNotice({ reason }: { reason: string }) {
  const explanation = reason === "MASTER_DISABLED" ? "The Vehicle Operations master switch is off."
    : reason === "FEATURE_DISABLED" ? "Vehicle Registry is off."
      : reason === "OUTSIDE_PILOT" ? "This account isn’t included in the import rollout."
        : reason === "SHADOW_ONLY" ? "The rollout is set to preview only."
          : "Imports aren’t enabled for this account and location.";
  return <div className={styles.error}>
    <p role="status"><strong>Read-only review.</strong> {explanation} No vehicles were created.</p>
    <p>A rollout manager can enable imports in <Link href="/settings/vehicle-operations" target="_blank" rel="noopener noreferrer">Vehicle Operations settings (opens in a new tab)</Link>. Then return here and click <strong>Review import</strong> again.</p>
  </div>;
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function readBase64(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read the workbook."));
    reader.onabort = () => reject(new Error("Workbook reading was canceled."));
    reader.onload = () => typeof reader.result === "string" && reader.result.includes(",")
      ? resolve(reader.result.split(",", 2)[1]) : reject(new Error("Could not read the workbook."));
    reader.readAsDataURL(file);
  });
}
async function request(action: string, values: object) {
  const response = await fetch("/api/vehicles/transfers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...values }) });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || "Data transfer failed. Please retry.");
  }
  return response;
}

export function InventoryTransferWorkspace({ locations, initialMode = "export", initialImportKind = "csv", initialDestination = "applications", initialPublishingView = "readiness", showDealerCenter = false }: { locations: { id: string; name: string; code: string }[]; initialMode?: "export" | "import" | "publish" | "desk"; initialPublishingView?: "readiness" | "history"; initialImportKind?: "csv" | "documents"; initialDestination?: "applications" | "website" | "google" | "meta"; showDealerCenter?: boolean }) {
  const [exportDestination, setExportDestination] = useState<Destination>(initialDestination);
  const [exportBusy, setExportBusy] = useState(false);
  const [mode, setMode] = useState<"export" | "import" | "publish" | "desk">(initialMode);
  const [importKind, setImportKind] = useState<"csv" | "documents">(initialImportKind);
  const [locationId, setLocationId] = useState(locations.length === 1 ? locations[0].id : "");
  const [csv, setCsv] = useState("");
  const [filename, setFilename] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [sourceRowCount, setSourceRowCount] = useState(0);
  const [unevenRows, setUnevenRows] = useState(0);
  const [rawText, setRawText] = useState<string | null>(null);
  const [separator, setSeparator] = useState<InventoryDelimiter | undefined>();
  const [workbook, setWorkbook] = useState("");
  const [sheets, setSheets] = useState<WorkbookInspection["sheets"]>([]);
  const [sheetId, setSheetId] = useState<number | undefined>();
  const [mapping, setMapping] = useState<Mapping>({});
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [results, setResults] = useState<TransferRow[] | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [page, setPage] = useState(1);
  const [rowFilter, setRowFilter] = useState("");
  const rows = results ?? preview?.rows ?? [];
  const ready = preview?.rows.filter(row => row.status === "READY").length ?? 0;
  const mappedCount = new Set(Object.values(mapping).filter(Boolean)).size;
  const created = results?.filter(row => row.status === "CREATED").length ?? 0;
  const visibleRows = rowFilter ? rows.filter(row => row.status === rowFilter) : rows;
  const pageCount = Math.max(1, Math.ceil(visibleRows.length / 50));
  function changeMode(nextMode: "export" | "import" | "publish" | "desk") {
    setMode(nextMode); setError(""); setNotice("");
    const url = new URL(window.location.href);
    url.searchParams.set("mode", nextMode);
    if (nextMode !== "publish") url.searchParams.delete("view");
    window.history.replaceState(null, "", url);
  }
  function invalidateImport() { setRowFilter(""); setPreview(null); setResults(null); setConfirmed(false); setPage(1); setError(""); setNotice(""); }
  function changeImportKind(kind: "csv" | "documents") {
    setImportKind(kind);
    const url = new URL(window.location.href);
    url.searchParams.set("kind", kind);
    window.history.replaceState(null, "", url);
  }
  async function run(label: string, task: () => Promise<void>) {
    setBusy(label); setError(""); setNotice("");
    try { await task(); } catch (error) { setError(error instanceof Error ? error.message : "Transfer failed."); } finally { setBusy(""); }
  }
  function acceptSpreadsheet(text: string, delimiter?: InventoryDelimiter) {
    const parsed = parseInventorySpreadsheet(text, delimiter);
    setCsv(text); setHeaders(parsed.headers); setMapping(suggestMapping(parsed.headers));
    setSourceRowCount(parsed.rows.length); setUnevenRows(parsed.unevenRows);
  }
  function clearSpreadsheet() {
    invalidateImport(); setCsv(""); setHeaders([]); setMapping({}); setSourceRowCount(0); setUnevenRows(0);
  }
  async function readWorkbook(source: string, requestedSheet?: number) {
    const result: WorkbookInspection = await (await request("read-workbook", {
      locationId, workbook: source, sheetId: requestedSheet
    })).json();
    setSheets(result.sheets); setSheetId(result.sheetId);
    if (result.csv) acceptSpreadsheet(result.csv, ",");
  }
  async function loadFile(file?: File) {
    if (!file) return;
    clearSpreadsheet(); setFilename(file.name); setWorkbook(""); setSheets([]); setSheetId(undefined); setRawText(null); setSeparator(undefined);
    await run("Reading file", async () => {
      if (file.size > MAX_CSV_BYTES) throw new Error("Choose a spreadsheet that is 2 MB or smaller.");
      if (/\.xlsx$/i.test(file.name)) {
        const encoded = await readBase64(file);
        setSeparator(",");
        await readWorkbook(encoded);
        setWorkbook(encoded);
        return;
      }
      if (!/\.(csv|tsv)$/i.test(file.name)) throw new Error("Choose CSV, TSV, or XLSX. For an older .xls file, save a copy as .xlsx first.");
      const text = decodeInventorySpreadsheetText(await file.arrayBuffer());
      const delimiter = /\.tsv$/i.test(file.name) ? "\t" : undefined;
      setRawText(text); setSeparator(delimiter);
      acceptSpreadsheet(text, delimiter);
    });
  }
  async function changeSeparator(value: string) {
    clearSpreadsheet();
    const delimiter = (value || undefined) as InventoryDelimiter | undefined;
    setSeparator(delimiter);
    if (rawText !== null) await run("Reading spreadsheet", async () => acceptSpreadsheet(rawText, delimiter));
  }
  async function chooseSheet(next: string) {
    clearSpreadsheet(); setSheetId(undefined);
    if (!next) return;
    await run("Reading worksheet", () => readWorkbook(workbook, Number(next)));
  }
  function downloadRowReport() {
    download(new Blob([inventoryCsv(["Spreadsheet row", "Vehicle / VIN", "Status", "Message"],
      rows.map(row => [row.row, row.vehicle, row.status, row.message]))], { type: "text/csv;charset=utf-8" }), "inventory-import-results.csv");
  }
  return <main className={styles.workspace}>
    <header className={styles.heading}><div><h1>Inventory Import / Export</h1><span>Bring vehicles in, download files, or manage listing feeds.</span></div><Link href="/vehicles/registry">Vehicle registry</Link></header>
    <div className={styles.layout}>
      <nav className={styles.rail} aria-label="Data transfer tasks">
        <button disabled={!!busy || exportBusy} aria-current={mode === "desk" ? "page" : undefined} onClick={() => changeMode("desk")}><LayoutGrid size={17} />Transfer desk</button>
        <button disabled={!!busy || exportBusy} aria-current={mode === "publish" ? "page" : undefined} onClick={() => changeMode("publish")}><Upload size={17} />Publishing</button>
        <button disabled={!!busy || exportBusy} aria-current={mode === "export" ? "page" : undefined} onClick={() => changeMode("export")}><ArrowDownToLine size={17} />Export</button>
        <button disabled={!!busy || exportBusy} aria-current={mode === "import" ? "page" : undefined} onClick={() => changeMode("import")}><ArrowUpFromLine size={17} />Import</button>
      </nav>
      <section className={styles.content} aria-label={mode === "desk" ? "Transfer desk" : mode === "publish" ? "Publishing destinations" : mode === "export" ? "Export inventory" : "Import vehicles"} aria-busy={!!busy || exportBusy}>
        {mode === "desk" ? <InventoryTransferOverview showDealerCenter={showDealerCenter} /> : <>
        <header className={styles.sectionHeading}><h2>{mode === "publish" ? "Publishing destinations" : mode === "export" ? "Export inventory" : "Import vehicles"}</h2><span className={styles.badge}>{mode === "import" && importKind === "documents" ? "Purchase documents" : mode === "import" ? "Spreadsheet" : mode === "publish" ? "Listing feeds" : "Files & feeds"}</span>{mode === "import" && importKind === "csv" ? <Link href="/vehicles/import-export?mode=import&history=1">Spreadsheet import history</Link> : null}</header>
        {mode === "import" ? <div className={styles.toolbar} role="tablist" aria-label="Import source"><button role="tab" aria-selected={importKind === "csv"} disabled={!!busy} onClick={() => changeImportKind("csv")}>Spreadsheet</button><button role="tab" aria-selected={importKind === "documents"} disabled={!!busy} onClick={() => changeImportKind("documents")}>Purchase documents</button>{showDealerCenter && <Link href="/dealercenter-reports?kind=INVENTORY">DealerCenter reports</Link>}</div> : null}
        {error ? <div role="alert" className={styles.error}>{error}</div> : null}
        {notice ? <div role="status" className={styles.success}>{notice}</div> : null}
        {mode === "import" && importKind === "csv" && <ol className={styles.transferSteps} aria-label="Spreadsheet import steps">
          {["Choose file", "Map columns", "Review rows", "Import ready rows"].map((label, index) => {
            const current = results || preview?.batchId && ready ? 3 : preview ? 2 : headers.length ? 1 : 0;
            return <li key={label} aria-current={index === current ? "step" : undefined}>{label}</li>;
          })}
        </ol>}
        {mode === "import" && <fieldset disabled={!!busy} className={styles.fields}>
          <label>Location<select value={locationId} onChange={event => { setLocationId(event.target.value); invalidateImport(); }}><option value="">Select location</option>{locations.map(location => <option key={location.id} value={location.id}>{location.name} ({location.code})</option>)}</select></label>
        </fieldset>}
        {mode === "publish" ? <InventoryPublishingPanel initialView={initialPublishingView} initialDestination={exportDestination === "google" || exportDestination === "meta" ? exportDestination : "website"} request={request} onBusyChange={setExportBusy} /> : mode === "export" ? <InventoryExportPanel locations={locations} destination={exportDestination} onDestinationChange={setExportDestination} onBusyChange={setExportBusy} request={request} download={download} /> : importKind === "documents" ? <PurchaseDocumentImport key={locationId} locationId={locationId} onBusyChange={setBusy} /> : <>
          <div className={styles.toolbar}>
            <label className={styles.upload}><Upload size={16} />Choose spreadsheet<input aria-label="Choose spreadsheet" disabled={!!busy || !locationId} type="file" accept=".csv,.tsv,.xlsx" onChange={event => { void loadFile(event.target.files?.[0]); event.target.value = ""; }} /></label>
            <button disabled={!!busy} onClick={() => download(new Blob([inventoryCsv(IMPORT_FIELDS.map(([key]) => key), [])], { type: "text/csv;charset=utf-8" }), "inventory-import-template.csv")}><FileDown size={16} />Template</button>
            <span>{filename || "No file selected"}</span><span className={styles.meta}>CSV, TSV, XLSX · up to {MAX_IMPORT_ROWS} rows, {MAX_INVENTORY_SOURCE_COLUMNS} columns and 2 MB</span>
          </div>
          {sheets.length > 1 && <fieldset disabled={!!busy} className={styles.fields}>
            <label>Worksheet<select value={sheetId ?? ""} onChange={event => void chooseSheet(event.target.value)}>
              <option value="">Select a worksheet</option>
              {sheets.map(sheet => <option key={sheet.id} value={sheet.id}>{sheet.name}</option>)}
            </select></label>
          </fieldset>}
          {rawText !== null && <details className={styles.band}><summary>Column separator</summary>
            <fieldset disabled={!!busy} className={styles.fields}><label>Column separator<select value={separator ?? ""} onChange={event => void changeSeparator(event.target.value)}>
              <option value="">Auto-detect</option><option value=",">Comma</option><option value={"\t"}>Tab</option><option value=";">Semicolon</option><option value="|">Pipe</option>
            </select></label></fieldset>
          </details>}
          {headers.length ? <section className={styles.band}><h3>Column mapping</h3>
            <InventoryTransferPresets key={locationId} kind="import" locationId={locationId} disabled={!!busy} canSave={!!(mapping.vin || mapping.nonVinReason)} values={{ headers, mapping }} request={request}
              onBusyChange={active => setBusy(active ? "Working on source mappings" : "")} onApply={preset => {
                if (preset.kind !== "import") return;
                const next = applyImportTransferPreset(preset, headers);
                invalidateImport();
                setMapping(next);
              }} />
            <p className={styles.meta}>{sourceRowCount} rows · {mappedCount} columns mapped · {headers.length - mappedCount} ignored. Review the suggested matches before continuing.</p>
            {unevenRows > 0 && <p className={styles.meta}>{unevenRows} rows have a different column count and won’t be imported. Review import to find the rows to correct.</p>}
            <fieldset disabled={!!busy} className={styles.mapping}>{IMPORT_FIELDS.map(([key, label]) => <label key={key}>{label}<select value={mapping[key] ?? ""} onChange={event => { setMapping({ ...mapping, [key]: event.target.value || undefined }); invalidateImport(); }}><option value="">Not imported</option>{headers.map(header => <option key={header} value={header}>{header}</option>)}</select></label>)}</fieldset></section> : null}
          <div className={styles.toolbar}><button disabled={!!busy || !csv || !locationId || (!mapping.vin && !mapping.nonVinReason)} onClick={() => run("Validating rows", async () => { const spreadsheet = await readBase64(new Blob([csv], { type: "text/plain;charset=utf-8" })); const result = await (await request("preview-import", { locationId, spreadsheet, delimiter: separator, mapping })).json(); setPreview(result); setResults(null); setConfirmed(false); setRowFilter(""); setPage(1); })}><Search size={16} />Review import</button>{preview ? <span>{ready} {preview.batchId ? "ready" : "passed validation"} · {preview.rows.length - ready} excluded</span> : headers.length && !mapping.vin && !mapping.nonVinReason ? <span>Map VIN or a non-VIN exception reason to continue.</span> : null}{rows.length > 0 ? <button type="button" disabled={!!busy} onClick={downloadRowReport}><FileDown size={16} />Download row report</button> : null}</div>
          {preview && "pausedReason" in preview ? <InventoryImportPausedNotice reason={preview.pausedReason} /> : null}
          {preview?.batchId && !results ? <div className={styles.confirm}><p>Creates new vehicle records only. Existing records, acquisition approvals and release status will not be changed.</p><label><input type="checkbox" disabled={!!busy || !ready} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />Create {ready} new vehicle records at {locations.find(location => location.id === locationId)?.name}</label><button className={styles.primary} disabled={!!busy || !ready || !confirmed} onClick={() => run("Importing vehicles", async () => { const result = await (await request("apply-import", { batchId: preview.batchId })).json(); setResults(result.rows); setRowFilter(""); setPage(1); setConfirmed(false); setNotice("Import completed. Review the row results below."); })}><Check size={16} />Import ready rows</button></div> : null}
          {results ? <div className={styles.toolbar}>{preview?.batchId && <Link href={`/vehicles/import-export?mode=import&batch=${encodeURIComponent(preview.batchId)}`}>View imported vehicles</Link>}<strong>{created} created · {results.filter(row => row.status === "FAILED").length} failed · {results.filter(row => ["DUPLICATE", "INVALID", "REVIEW"].includes(row.status)).length} excluded / review</strong>{results.some(row => row.status === "FAILED") ? <button disabled={!!busy} onClick={() => run("Retrying failed rows", async () => { setResults((await (await request("apply-import", { batchId: preview!.batchId })).json()).rows); setRowFilter(""); setPage(1); })}>Retry failed rows</button> : null}<button disabled={!!busy} title="Clear import results" onClick={invalidateImport}><X size={16} />Clear results</button></div> : null}
          {rows.length ? <><div className={styles.toolbar}><label>Row status<select value={rowFilter} onChange={event => { setRowFilter(event.target.value); setPage(1); }}><option value="">All rows</option>{Array.from(new Set(rows.map(row => row.status))).map(status => <option key={status} value={status}>{status}</option>)}</select></label><span>The row report includes all rows.</span></div><div className={styles.tableScroll}><table><caption className={styles.srOnly}>Import row results</caption><thead><tr><th>Spreadsheet row</th><th>Vehicle / VIN</th><th>Mapped values</th><th>Status</th><th>Result</th><th>Open</th></tr></thead><tbody>{visibleRows.slice((page - 1) * 50, page * 50).map(row => <tr key={row.row}><td>{row.row}</td><td>{row.vehicle}</td><td>{row.values ? <details><summary>View mapped values</summary><dl>{IMPORT_FIELDS.filter(([key]) => row.values?.[key]).map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{row.values?.[key]}</dd></div>)}</dl></details> : "-"}</td><td><span className={styles.status} data-status={row.status}>{row.status}</span></td><td>{row.message}</td><td>{row.vehicleId ? <Link href={`/vehicles/360/${encodeURIComponent(row.vehicleId)}`}>Vehicle record</Link> : "—"}</td></tr>)}</tbody></table></div><div className={styles.pagination}><span>{visibleRows.length} rows · page {page} of {pageCount}</span><button title="Previous page" aria-label="Previous page" disabled={!!busy || page === 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button><button title="Next page" aria-label="Next page" disabled={!!busy || page === pageCount} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button></div></> : null}
        </>}
        {busy ? <p role="status" className={styles.progress}>{busy}...</p> : null}
        </>}
      </section>
    </div>
  </main>;
}
