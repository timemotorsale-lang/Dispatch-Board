"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { INVENTORY_FORMS, INVENTORY_FORM_CATEGORIES, INVENTORY_FORM_PACKS, INVENTORY_FORM_SOURCE_GROUPS, inventoryFormSourceGroup, type InventoryForm } from "@/lib/inventory-forms-catalog";
import { externalSourceAction, externalSourceStatus } from "@/lib/inventory-forms-sources";
import { dailyForms, groupPacks, isResource, issuerFallback, ISSUER_DIRECTORIES, lifecycleGroup, LIFECYCLE_GROUPS, searchInventoryForms, validFavoriteIds } from "@/lib/inventory-forms-discovery";
import { readBrowserPreference, writeBrowserPreference } from "@/lib/browser-preferences";
import { INVENTORY_FORM_DESIGNS } from "@/lib/inventory-forms-design";
import { inventoryFormsHrefWithSelection, inventoryFormsSelection } from "@/lib/inventory-forms-navigation";
import styles from "./inventory-forms-workspace.module.css";
import { PurchasePdfPreview } from "./purchase-pdf-preview";

type FormInputs = Record<string, Record<string, string>>;
type VehicleContext = {
  vehicleId: string;
  vehicleLabel: string;
  vin?: string | null;
  stockNumber?: string | null;
  color?: string | null;
  mileage?: number | string | null;
  location?: string | null;
};
type Pack = { id: string; label: string; ids: string[]; updatedAt?: string; canEdit?: boolean };
type Saved = { id: string; name: string; href: string; createdAt: string };
export type InventoryFormsModel = {
  context: VehicleContext;
  defaultInputs?: FormInputs;
  inventoryUnitId?: string;
  historicalCycle?: boolean;
  packs: Pack[];
  saved: Saved[];
  canRender: boolean;
  canSave: boolean;
  canManagePacks: boolean;
  saveUnavailableReason?: string;
  unavailable?: Record<string, string>;
};
type BlankAccess = Pick<InventoryFormsModel, "canRender" | "unavailable">;
type Editor = { id: string; label: string; updatedAt?: string };
type Preview = { blank?: boolean; fillable?: boolean; url: string; fingerprint: string; requestId: string; filename: string; file: File };

export function inventoryFormsOutputRequest(action: "render" | "render-fillable" | "save", ids: string[], inputs: FormInputs, preview?: Pick<Preview, "fingerprint" | "requestId">) {
  return {
    action, ids, inputs: Object.fromEntries(ids.filter(id => inputs[id]).map(id => [id, inputs[id]])),
    ...(action === "save" && preview ? { fingerprint: preview.fingerprint, requestId: preview.requestId } : {}),
  };
}
const byId = new Map(INVENTORY_FORMS.map(form => [form.id, form]));
const statusLabel = { ready: "Template available", workflow: "In workflow", approval: "Approval required", provider: "Provider required" };

export function matchingInventoryForms(search: string, category: string, language: string, source = "") {
  return searchInventoryForms(search, category, language, source);
}

export function inventoryFormSelectionReason(form: InventoryForm, model: BlankAccess | null) {
  if (form.sourceUrl) return externalSourceStatus(form.sourceKind) + ": " + form.source;
  if (form.status === "approval") return `Not printable: ${form.source}. Manager must supply the approved template.`;
  if (form.status === "provider") return `Not printable: ${form.source}. Licensed source required.`;
  if (form.status === "workflow") return "Open the owning workflow to prepare this document.";
  if (model?.unavailable?.[form.id]) return model.unavailable[form.id];
  if (model && !model.canRender) return "PDF output is unavailable for this context or your role.";
  return null;
}

export function printableInventoryFormIds(ids: string[], model: BlankAccess | null) {
  return ids.filter(id => { const form = byId.get(id); return form && !inventoryFormSelectionReason(form, model); });
}
export function inventoryFormBlockers(ids: string[], inputs: FormInputs, model: BlankAccess | null) {
  const blocked: string[] = ids.length > 30 ? ["Select up to 30 forms per output."] : [];
  for (const id of ids) {
    const form = byId.get(id);
    if (!form) { blocked.push(`${id}: unavailable template`); continue; }
    if (form.status !== "ready") { blocked.push(`${form.label}: ${inventoryFormSelectionReason(form, model)}`); continue; }
    if (model?.unavailable?.[id]) { blocked.push(`${form.label}: ${model.unavailable[id]}`); continue; }
    for (const field of form.fields) {
      if (field.required && !inputs[id]?.[field.key]?.trim()) blocked.push(`${form.label}: enter ${field.label}`);
    }
  }
  return blocked;
}

function localHref(href: string | undefined, fallback: string) {
  return href?.startsWith("/") && !href.startsWith("//") && !href.includes("\\") ? href : fallback;
}

export function inventoryFormWorkflowHref(form: InventoryForm, vehicleId: string | undefined, context?: VehicleContext) {
  if (!vehicleId || form.status !== "workflow") return null;
  const id = encodeURIComponent(vehicleId);
  const base = `/vehicles/${id}`;
  switch (form.hrefKind) {
    case "acquisition": return { href: `/vehicles/acquisition-appraisal?vehicleId=${id}`, label: "Open acquisition workflow" };
    case "intake": return { href: `${base}/intake`, label: "Open intake" };
    case "appraisal": return { href: `/vehicles/acquisition-appraisal?vehicleId=${id}`, label: "Open appraisal" };
    case "recon":
    case "inspection":
    case "vendor":
    case "parts": return { href: `${base}/workbench`, label: "Open workbench" };
    case "pricing": return { href: `${base}/pricing`, label: "Open pricing" };
    case "marketing": return { href: `${base}/details?tab=marketing`, label: "Open marketing" };
    case "archive":
    case "library": return { href: `/vehicles/360/${id}?section=documents`, label: "Open vehicle documents" };
    case "sale": {
      const search = context?.vin || context?.stockNumber;
      return { href: search ? "/sales-documents?" + new URLSearchParams({ q: search }) : "/sales-documents", label: "Open sales documents" };
    }
    case "wholesale": return { href: "/vehicles/disposition-wholesale", label: "Find disposition case" };
    case "reservation": return { href: `${base}/details`, label: "Open vehicle reservation controls" };
    case "testDrive": return { href: "/crm-next/test-drives", label: "Find test drive" };
    case "title": return { href: `${base}/intake`, label: "Open title intake" };
    case "inventory": return { href: "/vehicles/inventory/units", label: "Find inventory unit" };
    default: return null;
  }
}

class RequestFailure extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
async function responseError(response: Response) {
  try {
    const data = await response.json();
    if (typeof data.error === "string") return data.error;
    if (typeof data.message === "string") return data.message;
  } catch { /* non-JSON errors still receive a useful status */ }
  return `Request failed (${response.status}). Retry when the console is available.`;
}

type WorkspaceProps = {
  vehicleId?: string;
  inventoryUnitId?: string;
  returnTo?: string;
  chooseVehicleHref?: string;
  initialModel?: InventoryFormsModel;
  blankAccess?: BlankAccess;
  initialSelected?: string[];
  initialPackId?: string;
  roles?: string[];
  favoriteScope?: string;
  initialTab?: "daily" | "forms" | "packs" | "saved" | "resources";
};
export function InventoryFormsWorkspace(props: WorkspaceProps) {
  return <Workspace key={`${props.favoriteScope ?? "anonymous"}:${props.vehicleId ?? "catalog"}:${props.inventoryUnitId ?? "active"}`} {...props}/>;
}
export function inventoryFormsEndpoint(vehicleId?: string, inventoryUnitId?: string) {
  return vehicleId ? `/api/vehicles/${encodeURIComponent(vehicleId)}/forms${inventoryUnitId ? "?" + new URLSearchParams({ inventoryUnitId }) : ""}` : null;
}
export function InventoryFormsPrintAction({ preview, disabled }: { preview: Pick<Preview, "url"> | null; disabled?: boolean }) {
  return preview && !disabled ? <a className={styles.button} href={preview.url} target="_blank" rel="noopener noreferrer" title="Use the PDF viewer Print control; download the PDF if your browser has no viewer.">Print</a> : <button type="button" disabled>Print</button>;
}
function unverifiedDirectSource(form: InventoryForm) {
  return ["mn-demo-plates","mn-dealer-new-checklist","mn-dealer-workers-comp"].includes(form.id);
}
function ExternalSourceLink({form}: {form:InventoryForm}) {
  const fallback = issuerFallback(form);
  return form.sourceUrl ? <><a className={styles.workflow} href={form.sourceUrl} target="_blank" rel="noopener noreferrer" title={form.sourceAgency ?? form.source}>{unverifiedDirectSource(form) ? "Try original PDF" : externalSourceAction(form.sourceKind)}</a>{fallback && form.sourceKind === "official-pdf" && <a className={styles.workflow} href={fallback.url} target="_blank" rel="noopener noreferrer" title={fallback.label}>Issuer reference</a>}</> : null;
}
function Workspace({ vehicleId, inventoryUnitId, returnTo, chooseVehicleHref = "/vehicles", initialModel, blankAccess, initialSelected = [], initialPackId, roles = [], favoriteScope, initialTab = "daily" }: WorkspaceProps) {
  const endpoint = inventoryFormsEndpoint(vehicleId, inventoryUnitId);
  const [model, setModel] = useState<InventoryFormsModel | null>(initialModel ?? null);
  const [loading, setLoading] = useState(Boolean(endpoint && !initialModel));
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<NonNullable<WorkspaceProps["initialTab"]>>(initialTab);
  const [lifecycle, setLifecycle] = useState("");
  const [resourceQuery, setResourceQuery] = useState("");
  const [packQuery, setPackQuery] = useState("");
  const [packContext, setPackContext] = useState<Pack | null>(()=>[...INVENTORY_FORM_PACKS,...(initialModel?.packs ?? [])].find(pack=>pack.id===initialPackId) ?? null);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [volatileFavorites, setVolatileFavorites] = useState<string[] | null>(null);
  const favoriteKey = favoriteScope ? "tms:inventory-forms:favorites:v2:"+favoriteScope : "";
  const subscribeFavorites = useCallback((listener: () => void) => {
    window.addEventListener("storage", listener);
    window.addEventListener("tms-inventory-favorites", listener);
    return () => {window.removeEventListener("storage", listener); window.removeEventListener("tms-inventory-favorites", listener);};
  },[]);
  const favoriteSnapshot = useSyncExternalStore(subscribeFavorites, () => favoriteKey ? readBrowserPreference(favoriteKey) ?? "[]" : "[]", () => "[]");
  let storedFavorites: string[] = [];
  try { storedFavorites = validFavoriteIds(JSON.parse(favoriteSnapshot)); } catch { /* malformed preference is nonessential */ }
  const favorites = volatileFavorites ?? storedFavorites;
  function toggleFavorite(id: string) {
    const next = validFavoriteIds(favorites.includes(id) ? favorites.filter(x=>x!==id) : [...favorites,id]);
    if (favoriteKey && writeBrowserPreference(favoriteKey,JSON.stringify(next))) {
      setVolatileFavorites(null); window.dispatchEvent(new Event("tms-inventory-favorites"));
    } else setVolatileFavorites(next);
  }
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [language, setLanguage] = useState("");
  const [source, setSource] = useState("");
  const [selected, setSelected] = useState<string[]>(() => inventoryFormsSelection(initialSelected));
  const [inputs, setInputs] = useState<FormInputs>(()=>initialModel?.defaultInputs ?? {});
  const [editor, setEditor] = useState<Editor | null>(null);
  const [archive, setArchive] = useState<Pack | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [savedPreview, setSavedPreview] = useState<string | null>(null);
  const active = useRef(false);
  const previewSection = useRef<HTMLElement>(null);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!endpoint) return;
    setLoading(true); setStale(true);
    try {
      const response = await fetch(endpoint, { cache: "no-store", signal });
      if (!response.ok) throw new RequestFailure(await responseError(response), response.status);
      const data: InventoryFormsModel = await response.json();
      if (data.context.vehicleId !== vehicleId || (inventoryUnitId && data.inventoryUnitId !== inventoryUnitId)) throw new Error("Vehicle context changed. Reopen this tool.");
      if (!signal?.aborted) { setModel(data); setError(""); setStale(false); }
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : "Unable to load forms.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [endpoint, vehicleId, inventoryUnitId]);

  useEffect(() => {
    if (initialModel) return;
    const controller = new AbortController();
    void Promise.resolve().then(() => { if (!controller.signal.aborted) return refresh(controller.signal); });
    return () => controller.abort();
  }, [refresh, initialModel]);
  useEffect(() => {
    return () => { if (preview) URL.revokeObjectURL(preview.url); };
  }, [preview]);

  useEffect(() => { if (preview) previewSection.current?.scrollIntoView({ block: "start" }); }, [preview]);

  const hasFilters = Boolean(query.trim() || category || language || source || lifecycle);
  const matches = searchInventoryForms(query, category, language, source, lifecycle);
  const visible = (tab === "daily" && !hasFilters && !favoritesOnly ? dailyForms(roles,favorites,model?.historicalCycle) :
    matches.filter(form => (hasFilters || !isResource(form)) && (!favoritesOnly || favorites.includes(form.id))));
  const resources = INVENTORY_FORMS.filter(isResource).filter(form=>[form.label,form.sourceAgency,form.source].join(" ").toLowerCase().includes(resourceQuery.trim().toLowerCase()));
  const issuerResources = ISSUER_DIRECTORIES.filter(row=>[row.label,row.purpose].join(" ").toLowerCase().includes(resourceQuery.trim().toLowerCase()));
  const languages = [...new Set(INVENTORY_FORMS.map(form => form.language))];
  const access = vehicleId ? model : blankAccess ?? null;
  const blocked = vehicleId ? inventoryFormBlockers(selected, inputs, model) : [
    ...(selected.length > 30 ? ["Select up to 30 forms per output."] : []),
    ...selected.flatMap(id => {
      const form = byId.get(id);
      const reason = form ? inventoryFormSelectionReason(form, access) : "Unavailable template";
      return reason ? [`${form?.label ?? id}: ${reason}`] : [];
    }),
  ];
  const printable = printableInventoryFormIds(selected, access);
  const unavailableCount = selected.length - printable.length;
  const selectedForms = selected.flatMap(id => { const form = byId.get(id); return form ? [form] : []; });
  const packs: Pack[] = [...INVENTORY_FORM_PACKS, ...(model?.packs ?? [])];
  const packGroups = groupPacks(packs.filter(pack=>[pack.label,...pack.ids.map(id=>byId.get(id)?.label)].join(" ").toLowerCase().includes(packQuery.trim().toLowerCase())));
  const restrictedSelection = selectedForms.some(form => form.sensitivity === "restricted" || form.reviewOnly || ["Sourcing & appraisal", "Cost & valuation"].includes(form.category));
  const invalidate = () => { setPreview(null); setSavedPreview(null); setNotice(""); };
  const select = (ids: string[]) => { setSelected([...new Set(ids)]); invalidate(); };
  const toggle = (id: string) => select(selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id]);
  const changeField = (formId: string, key: string, value: string) => {
    setInputs(current => ({ ...current, [formId]: { ...current[formId], [key]: value } }));
    invalidate();
  };
  const renderAllowed = Boolean(endpoint && model?.canRender && !loading && !stale && selected.length && blocked.length === 0);
  const blankAllowed = Boolean(!vehicleId && blankAccess?.canRender && selected.length && blocked.length === 0);
  async function request(body: Record<string, unknown>) {
    if (!endpoint) throw new Error("Choose a vehicle first.");
    const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok) throw new RequestFailure(await responseError(response), response.status);
    return response;
  }
  async function run(operation: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(true); setError(""); setNotice("");
    try { await operation(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to complete request. Try again."); }
    finally { active.current = false; setBusy(false); }
  }
  async function prepare(fillable = false) {
    if (!renderAllowed) { setError(blocked[0] ?? "Choose a vehicle with PDF output access and select an available form."); return; }
    await run(async () => {
      const response = await request(inventoryFormsOutputRequest(fillable ? "render-fillable" : "render", selected, inputs));
      const fingerprint = response.headers.get("X-Inventory-Forms-Fingerprint");
      const blob = await response.blob();
      if (!fingerprint || blob.type.split(";")[0] !== "application/pdf" || !blob.size) throw new Error("No usable PDF returned. Retry preview.");
      setSavedPreview(null);
      const file = new File([blob], fillable ? "TMS-inventory-forms-fillable.pdf" : "TMS-inventory-forms.pdf", { type: "application/pdf" });
      setPreview({ fillable, url: URL.createObjectURL(file), fingerprint, requestId: crypto.randomUUID(), filename: file.name, file });
    });
  }
  async function prepareBlank(fillable = false) {
    if (!blankAllowed) { setError(blocked[0] ?? "Select an available blank form."); return; }
    await run(async () => {
      setPreview(null);
      const response = await fetch("/api/vehicles/forms/blank", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: selected, fillable }) });
      if (!response.ok) throw new RequestFailure(await responseError(response), response.status);
      const blob = await response.blob();
      if (blob.type.split(";")[0] !== "application/pdf" || !blob.size) throw new Error("No usable blank PDF returned. Retry preview.");
      const file = new File([blob], fillable ? "TMS-blank-inventory-forms-fillable.pdf" : "TMS-blank-inventory-forms.pdf", { type: "application/pdf" });
      setPreview({ blank: true, fillable, url: URL.createObjectURL(file), fingerprint: "", requestId: crypto.randomUUID(), filename: file.name, file });
    });
  }
  async function saveDocument() {
    if (!preview || preview.blank || preview.fillable || !model?.canSave || restrictedSelection || loading || stale) return;
    await run(async () => {
      let response: Response;
      try { response = await request(inventoryFormsOutputRequest("save", selected, inputs, preview)); }
      catch (error) {
        if (error instanceof RequestFailure && error.status === 409) invalidate();
        throw error;
      }
      const data: { saved: Saved } = await response.json();
      setSavedPreview(data.saved.href);
      setModel(current => current ? { ...current, saved: [data.saved, ...current.saved.filter(row => row.id !== data.saved.id)] } : current);
      setNotice("Saved to vehicle documents.");
    });
  }
  async function savePack() {
    if (!editor || !selected.length || selected.length > 30 || !editor.label.trim() || loading || stale || !model?.canManagePacks) return;
    await run(async () => {
      const response = await request({ action: editor.updatedAt ? "update-pack" : "create-pack", ...editor, label: editor.label.trim(), ids: selected });
      const { pack }: { pack: Pack } = await response.json();
      setModel(current => current ? { ...current, packs: [...current.packs.filter(item => item.id !== pack.id), pack] } : current);
      setEditor(null); setNotice("Print pack saved."); setTab("packs");
    });
  }
  async function archivePack(pack: Pack) {
    if (stale || loading || !model?.canManagePacks) return;
    await run(async () => {
      await request({ action: "archive-pack", id: pack.id, updatedAt: pack.updatedAt, label: pack.label, ids: pack.ids });
      setModel(current => current ? { ...current, packs: current.packs.filter(item => item.id !== pack.id) } : current);
      setArchive(null); setNotice("Print pack archived.");
    });
  }
  function renderPackMember(id: string) {
    const form = byId.get(id);
    if (!form) return <span className={styles.muted}>Unavailable template</span>;
    const reason = inventoryFormSelectionReason(form,access);
    const link = !model?.historicalCycle ? inventoryFormWorkflowHref(form,vehicleId,model?.context) : null;
    return form.sourceUrl ? <ExternalSourceLink form={form}/> : link ? <a className={styles.workflow} href={link.href}>{link.label}</a> : reason ? <span className={styles.muted}>{reason}</span> : <span className={styles.muted}>{form.reviewOnly ? "Review draft" : "Native form"}</span>;
  }
  const result = (form: InventoryForm) => access?.unavailable?.[form.id] ?? (form.status === "ready" && access && !access.canRender ? "Output unavailable" : form.status === "ready" && access?.canRender && !stale && !loading ? (form.reviewOnly ? "Draft preview" : "Ready") : form.sourceUrl ? (unverifiedDirectSource(form) ? "PDF link not reverified" : externalSourceStatus(form.sourceKind)) : form.status === "approval" ? "Template not installed" : form.status === "workflow" ? "Open workflow" : statusLabel[form.status]);
  return (
    <section className={styles.workspace} aria-label="Forms & Documents">
      <header className={styles.context}>
        <div>
          <h1>Forms &amp; Documents</h1>
          {model?.context ? <div className={styles.vehicle}>
            <strong>{model.context.vehicleLabel}</strong>
            {model.historicalCycle && <span className={styles.cycle}>Closed cycle · Current vehicle facts</span>}
            {model.context.color && <span>{model.context.color}</span>}
            {model.context.stockNumber && <span>Stock {model.context.stockNumber}</span>}
            {model.context.vin && <span>VIN {model.context.vin}</span>}
            {model.context.mileage != null && <span>{typeof model.context.mileage === "number" ? `${model.context.mileage} mi` : model.context.mileage}</span>}
          </div> : !vehicleId ? <span>Preview blank forms or choose a vehicle to prefill.</span> : <span>{loading ? "Loading vehicle…" : "Vehicle context unavailable"}</span>}
        </div>
        <a href={localHref(returnTo, vehicleId ? `/vehicles/${encodeURIComponent(vehicleId)}/details` : "/vehicles")}>← Return</a>
      </header>
      {!vehicleId && <InventoryFormsVehiclePicker selected={selected} packId={packContext?.id} fallback={chooseVehicleHref}/>}
      <nav className={styles.tabs} aria-label="Document tools">
        <button type="button" aria-pressed={tab === "daily"} onClick={() => {setTab("daily"); setFavoritesOnly(false);}}>Frequently Used</button>
        <button type="button" aria-pressed={tab === "forms"} onClick={() => {setTab("forms"); setFavoritesOnly(false);}}>All Forms</button>
        <button type="button" aria-pressed={tab === "packs"} onClick={() => setTab("packs")}>Print Packs</button>
        <button type="button" aria-pressed={tab === "saved"} onClick={() => setTab("saved")}>Saved Documents</button>
        <button type="button" aria-pressed={tab === "resources"} onClick={() => setTab("resources")}>Supplies &amp; Resources</button>
        {endpoint && <button className={styles.refresh} type="button" onClick={() => { invalidate(); void refresh(); }} disabled={busy || loading}>Refresh</button>}
      </nav>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {notice && <p className={styles.notice} role="status">{notice} {savedPreview && <a href={localHref(savedPreview, "/document-library")}>Open saved copy</a>}</p>}
      {editor && <div className={styles.editor}>
        <label>Pack name <input maxLength={80} value={editor.label} disabled={busy} onChange={event => setEditor({ ...editor, label: event.target.value })}/></label>
        <span>{selected.length} forms</span>
        <button type="button" disabled={busy || loading || stale || !selected.length || selected.length > 30 || !editor.label.trim()} onClick={() => void savePack()}>Save pack</button>
        <button type="button" disabled={busy} onClick={() => setEditor(null)}>Cancel</button>
      </div>}
      {!vehicleId && <div className={styles.actions} role="group" aria-label="Selected form actions">
        <span>{selected.length} selected <button type="button" onClick={() => select([])} disabled={busy || !selected.length}>Clear</button></span>
        <div>
          <button className={styles.primary} type="button" disabled={busy || !blankAllowed} onClick={() => void prepareBlank()}>{busy ? "Preparing." : "Preview blank"}</button>
          <button type="button" disabled={busy || !blankAllowed} onClick={() => void prepareBlank(true)}>Fill blank PDF</button>
          {preview ? <a className={styles.button} href={preview.url} download={preview.filename}>{preview.fillable ? "Download fillable PDF" : "Download PDF"}</a> : <button type="button" disabled>Download PDF</button>}
          <InventoryFormsPrintAction preview={preview} disabled={busy}/>
        </div>
        <small>{!blankAccess?.canRender ? "Blank PDF output is unavailable for your permissions." : blocked.length ? "Resolve the selected forms before preview." : preview ? "Blank template. No vehicle attached or copy saved." : "Select forms to preview. Choose a vehicle only to prefill."}</small>
      </div>}
      {vehicleId && <div className={styles.actions} role="group" aria-label="Selected form actions">
        <span>{selected.length} selected <button type="button" onClick={() => select([])} disabled={busy || !selected.length}>Clear</button></span>
        <div>
          {model?.canManagePacks && !editor && <button type="button" disabled={busy || !selected.length} onClick={() => setEditor({ id: crypto.randomUUID(), label: "" })}>Save as Print Pack</button>}
          <button className={styles.primary} type="button" disabled={busy || !renderAllowed} onClick={() => void prepare()}>{busy ? "Preparing…" : "Preview"}</button>
          <button type="button" disabled={busy || !renderAllowed} onClick={() => void prepare(true)}>Fill PDF</button>
          {preview ? <a className={styles.button} href={preview.url} download={preview.filename}>{preview.fillable ? "Download fillable PDF" : "Download PDF"}</a> : <button type="button" disabled>Download PDF</button>}
          <InventoryFormsPrintAction preview={preview} disabled={busy}/>
          <button type="button" disabled={!preview || preview.fillable || !model?.canSave || restrictedSelection || loading || stale || busy || Boolean(savedPreview)} title={restrictedSelection ? "Use the approved owning workflow archive." : model?.saveUnavailableReason} onClick={() => void saveDocument()}>{savedPreview ? "Copy saved" : "Save copy"}</button>
        </div>
        {!preview && model?.canRender && <small>{blocked.length ? "Resolve the selected forms before preview." : selected.length ? "Preview or Fill PDF, then print or download." : "Select a printable form to preview."}</small>}
        {model && !model.canRender && <small>PDF preparation is unavailable for this vehicle or your permissions. Refresh or contact your manager.</small>}
        {preview && restrictedSelection && <small>Restricted or review-draft forms cannot be saved here. Use the approved owning workflow archive.</small>}
        {preview && model && !model.canSave && !restrictedSelection && <small>{model.saveUnavailableReason ?? "Saving is unavailable for this context."}</small>}
      </div>}
      {selected.length > 0 && <div className={styles.selection}>
        <details open={Boolean(editor || unavailableCount || selectedForms.some(form => form.status === "ready" && form.fields.length))}>
          <summary>Selected forms ({selected.length})</summary>
          <ol>{selected.map(id => {
            const form = byId.get(id);
            return <li key={id}>
              <span>{form?.label ?? id}</span>{form && inventoryFormSelectionReason(form, access) && <small className={styles.blockReason}>{inventoryFormSelectionReason(form, access)} {form.sourceUrl && <ExternalSourceLink form={form}/>} {vehicleId && !model?.historicalCycle && inventoryFormWorkflowHref(form, vehicleId, model?.context) && <a href={inventoryFormWorkflowHref(form, vehicleId, model?.context)!.href}>{inventoryFormWorkflowHref(form, vehicleId, model?.context)!.label}</a>}</small>}<button type="button" disabled={busy} aria-label={`Remove ${form?.label ?? id}`} onClick={() => toggle(id)}>Remove</button>
              {vehicleId && form?.status === "ready" && !model?.unavailable?.[id] && form.fields.length > 0 && <div className={styles.fields}>{form.fields.map(field => <label key={field.key}>{field.label}{field.required && " *"} {INVENTORY_FORM_DESIGNS[id]?.sections.some(section => section.fields.some(design => design.key === field.key && ["narrative","checklist"].includes(design.kind))) ? <textarea rows={2} maxLength={1000} value={inputs[id]?.[field.key] ?? ""} required={field.required} disabled={busy} onChange={event => changeField(id, field.key, event.target.value)}/> : <input maxLength={1000} value={inputs[id]?.[field.key] ?? ""} required={field.required} disabled={busy} onChange={event => changeField(id, field.key, event.target.value)}/>}</label>)}</div>}
            </li>;
          })}</ol>
        </details>
        {blocked.length > 0 && <details open className={styles.requirements}><summary>{blocked.length} item{blocked.length === 1 ? "" : "s"} to resolve before preview</summary><ul>{blocked.map(reason => <li key={reason}>{reason}</li>)}</ul>{unavailableCount > 0 && printable.length > 0 && <button type="button" disabled={busy || Boolean(editor)} onClick={() => select(printable)}>Keep {printable.length} printable form{printable.length === 1 ? "" : "s"} (remove {unavailableCount})</button>}</details>}
      </div>}
      {preview && <section ref={previewSection} className={styles.preview} aria-label="PDF preview">
        <div><strong>{preview.blank ? (preview.fillable ? "Blank fillable PDF" : "Blank PDF preview") : preview.fillable ? "Fillable PDF" : "PDF preview"}</strong><a href={preview.url} target="_blank" rel="noreferrer">{preview.fillable ? "Open fillable PDF to type" : "Open PDF viewer"}</a><button type="button" onClick={() => setPreview(null)} disabled={busy}>Close preview</button></div>
        {preview.fillable && <p className={styles.notice}>Open the fillable PDF in a PDF viewer, type into the fields, then use the viewer to save or print your completed copy. Viewer edits are not saved to Dispatch Board. {!preview.blank && "To archive a copy here, enter values in the form fields, then use Preview and Save copy."}</p>}
        <PurchasePdfPreview key={preview.requestId} file={preview.file} label="Selected inventory forms PDF"/>
      </section>}
      {packContext && <section className={styles.packContext} aria-label="Selected pack checklist">
        <div><strong>{packContext.label} — pack checklist</strong><button type="button" onClick={() => setPackContext(null)}>Dismiss checklist</button></div>
        <p className={styles.muted}>Native selection is not a complete transaction packet. Open remaining sources separately.</p>
        <ul>{packContext.ids.map(id => <li key={id}>{byId.get(id)?.label ?? id} — {selected.includes(id) ? "Selected" : "Not selected"} {renderPackMember(id)}</li>)}</ul>
      </section>}
      {(tab === "forms" || tab === "daily") && <>
        <div className={styles.filters}>
          <label className={styles.search}>Search forms <input value={query} placeholder="Form name, alias or ID" onChange={event => setQuery(event.target.value)}/></label>
          <label>Lifecycle <select value={lifecycle} onChange={event => setLifecycle(event.target.value)}><option value="">All</option>{LIFECYCLE_GROUPS.map(item=><option key={item}>{item}</option>)}</select></label>
          <label>Category <select value={category} onChange={event => setCategory(event.target.value)}><option value="">All</option>{INVENTORY_FORM_CATEGORIES.map(item => <option key={item}>{item}</option>)}</select></label>
          <label>Language <select value={language} onChange={event => setLanguage(event.target.value)}><option value="">All</option>{languages.map(item => <option key={item}>{item}</option>)}</select></label>
          <label>Source <select value={source} onChange={event => setSource(event.target.value)}><option value="">All</option>{INVENTORY_FORM_SOURCE_GROUPS.map(item => <option key={item}>{item}</option>)}</select></label>
          <label className={styles.favoriteFilter}><input type="checkbox" checked={favoritesOnly} onChange={event=>setFavoritesOnly(event.target.checked)}/> Favorites</label>
          <button className={styles.reset} type="button" onClick={() => { setQuery(""); setCategory(""); setLanguage(""); setSource(""); setLifecycle(""); setFavoritesOnly(false); }}>Reset</button>
        </div>
        <div className={styles.listSummary}><span>{visible.length} {hasFilters ? "matches across catalog" : favoritesOnly ? "favorites" : tab === "daily" ? "frequently used forms" : "forms"}</span><span>{volatileFavorites ? "Favorites for this session" : "Favorites on this device"}</span></div>
        <div className={styles.list} role="region" aria-label="Forms list" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">Form</th><th scope="col">Lifecycle / Category</th><th scope="col" className={styles.languageColumn}>Language</th><th scope="col" className={styles.typeColumn}>Type</th><th scope="col" className={styles.sourceColumn}>Source</th><th scope="col" className={styles.revisionColumn}>Revision</th><th scope="col">Availability</th></tr></thead>
            <tbody>{visible.map(form => {
              const link = model?.historicalCycle ? null : inventoryFormWorkflowHref(form, vehicleId, model?.context);
              const reason = inventoryFormSelectionReason(form, access);
              return <tr key={form.id}>
                <td><div className={styles.formIdentity}>
                  {!reason || editor || selected.includes(form.id) ? <label className={styles.select}><input type="checkbox" checked={selected.includes(form.id)} disabled={busy} onChange={() => toggle(form.id)}/><span>{form.label}{form.reviewOnly && " (review draft)"}</span></label> : <span className={styles.unselectable}>{form.label}</span>}
                  {!isResource(form) && <button type="button" className={styles.favorite} aria-pressed={favorites.includes(form.id)} aria-label={(favorites.includes(form.id) ? "Remove favorite: " : "Add favorite: ")+form.label} onClick={()=>toggleFavorite(form.id)}>{favorites.includes(form.id) ? "★" : "☆"}</button>}
                  <details className={styles.meta}><summary aria-label={`Details for ${form.label}`}>Details</summary><div>ID: {form.sourceFormId ?? form.id} · Rev: {form.version} · {form.type} · {form.jurisdiction} · Category: {form.category} · Language: {form.language} · Source: {form.sourceAgency && <>{form.sourceAgency} · </>}{form.source} · Signature: {form.signatureCapability}{form.sourceCheckedOn && <small className={styles.blockReason}>Source reviewed {form.sourceCheckedOn}; confirm current edition before use.</small>}{reason && !form.sourceUrl && <small className={styles.blockReason}>{reason}</small>}</div></details>
                </div></td>
                <td title={form.category}>{lifecycleGroup(form)}</td><td className={styles.languageColumn}>{form.language}</td>
                <td className={styles.typeColumn}>{form.type}</td><td className={styles.sourceColumn}>{inventoryFormSourceGroup(form)}</td><td className={styles.revisionColumn}>{form.version}</td>
                <td><div className={styles.availability}><span title={reason ?? undefined} className={form.status === "ready" && access?.canRender && !access?.unavailable?.[form.id] ? styles.ready : styles.restricted}>{result(form)}</span>{form.sourceUrl ? <ExternalSourceLink form={form}/> : link ? <a className={styles.workflow} href={link.href}>{link.label}</a> : form.status === "workflow" && !vehicleId ? <span className={styles.muted}>Choose vehicle</span> : null}</div></td>
              </tr>;
            })}</tbody>
          </table>
          {!visible.length && <p className={styles.empty}>No forms match your filters.</p>}
        </div>
      </>}
      {tab === "packs" && <>
        <div className={styles.filters}><label className={styles.search}>Search packs <input value={packQuery} onChange={e=>setPackQuery(e.target.value)} placeholder="Pack or form name"/></label></div>
        <div className={styles.list} role="region" aria-label="Print packs">
          {packGroups.map(group=><section key={group.label}><h2 className={styles.groupHeading}>{group.label}</h2>
            {group.packs.map(pack => {
              const nativeIds = printableInventoryFormIds(pack.ids,access);
              return <div className={styles.pack} key={pack.id}>
                <div><strong>{pack.label}</strong> <span className={styles.muted}>· {nativeIds.length} {model ? "eligible" : "native"} / {pack.ids.length - nativeIds.length} separate or blocked</span>
                  <details><summary>View forms ({pack.ids.length})</summary><ul>{pack.ids.map(id=><li key={id}>{byId.get(id)?.label ?? id} {renderPackMember(id)}</li>)}</ul></details>
                </div>
                <div className={styles.packActions}>
                  {nativeIds.length > 0 && <button type="button" disabled={busy || Boolean(editor)} onClick={()=>{setPackContext(pack);select(nativeIds);setTab("forms");}}>Select {nativeIds.length} {nativeIds.length===pack.ids.length?"forms":"native forms only"}</button>}
                  {pack.canEdit && model?.canManagePacks && <><button type="button" disabled={busy} onClick={()=>{setPackContext(null);select(pack.ids);setEditor({id:pack.id,label:pack.label,updatedAt:pack.updatedAt});setTab("forms");}}>Edit</button><button type="button" disabled={busy} onClick={()=>setArchive(pack)}>Archive</button></>}
                </div>
              </div>;
            })}
          </section>)}
          {!packGroups.length && <p className={styles.empty}>No matching packs.</p>}
          {archive && <div className={styles.editor} role="alert"><span>Archive {archive.label}?</span><button disabled={busy} type="button" onClick={() => void archivePack(archive)}>Confirm archive</button><button type="button" disabled={busy} onClick={() => setArchive(null)}>Cancel</button></div>}
        </div>
      </>}
      {tab === "resources" && <>
        <div className={styles.filters}><label className={styles.search}>Search supplies &amp; resources <input value={resourceQuery} onChange={event=>setResourceQuery(event.target.value)} placeholder="Provider or resource"/></label></div>
        <div className={styles.list} role="region" aria-label="Supplies and resources">
          <h2 className={styles.groupHeading}>Dealership suppliers &amp; industry references</h2>
          {resources.map(form=><div className={styles.pack} key={form.id}><div><strong>{form.label}</strong> <span className={styles.muted}>· {externalSourceStatus(form.sourceKind)}</span><div className={styles.muted}>{form.source}</div></div><ExternalSourceLink form={form}/></div>)}
          {!resources.length && <p className={styles.empty}>No matching suppliers or industry resources.</p>}
          <h2 className={styles.groupHeading}>Official issuer directories</h2>
          {issuerResources.map(row=><div className={styles.pack} key={row.label}><span><strong>{row.label}</strong> <span className={styles.muted}>· {row.purpose}</span></span><a className={styles.workflow} href={row.url} target="_blank" rel="noopener noreferrer">Open issuer</a></div>)}
          {!issuerResources.length && <p className={styles.empty}>No matching issuer directories.</p>}
        </div>
      </>}
      {tab === "saved" && <div className={styles.list} role="region" aria-label="Saved documents">
        {!vehicleId ? <p className={styles.empty}>Choose a vehicle first.</p> : !(model?.saved?.length) ? <p className={styles.empty}>No generated copies saved here yet.</p> : model.saved.map(row => <div className={styles.pack} key={row.id}><span>{row.name} <span className={styles.muted}>· {new Date(row.createdAt).toLocaleDateString()}</span></span><div className={styles.packActions}><a href={localHref(row.href, "/document-library")} target="_blank" rel="noopener noreferrer">Open PDF / Print</a><a href={localHref(row.href, "/document-library")} download={row.name}>Download PDF</a></div></div>)}
        {vehicleId && <p><a href={`/vehicles/360/${encodeURIComponent(vehicleId)}?section=documents`}>Open vehicle document archive</a> · <a href="/document-library">Document Library</a></p>}
      </div>}
    </section>
  );
}







type PickerRow = { id: string; inventoryNumber?: string | null; vehicle: { id: string; year?: number | null; make?: string | null; model?: string | null; vin?: string | null; stockNumber?: string | null; vehicleNumber?: string | null }; location?: { name: string } };
type PickerResult = { items: PickerRow[]; page: number; totalPages: number };
export function InventoryFormsVehiclePicker({ selected, fallback, packId }: { selected: string[]; fallback: string; packId?: string }) {
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState({ query: "", page: 1, retry: 0 });
  const [result, setResult] = useState<PickerResult | null>(null);
  const [chosen, setChosen] = useState("");
  const [failure, setFailure] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/inventory-units?${new URLSearchParams({ query: search.query, page: String(search.page), pageSize: "25", scope: "open" })}`, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error(await responseError(response));
        const data: PickerResult = await response.json();
        if (!controller.signal.aborted) { setResult(data); setLoading(false); }
      } catch (error) {
        if (!controller.signal.aborted) { setFailure(error instanceof Error ? error.message : "Unable to find vehicles."); setLoading(false); }
      }
    }
    void load();
    return () => controller.abort();
  }, [search]);
  function find(query: string, page = 1) {
    setLoading(true); setFailure(""); setChosen(""); setResult(null);
    setSearch(previous => ({ query, page, retry: previous.retry + 1 }));
  }
  const row = result?.items.find(item => item.id === chosen);
  const label = (item: PickerRow) => [ [item.vehicle.year, item.vehicle.make, item.vehicle.model].filter(Boolean).join(" ") || "Vehicle", item.inventoryNumber || item.vehicle.stockNumber || item.vehicle.vehicleNumber || item.vehicle.vin || item.id, item.location?.name ].filter(Boolean).join(" · ");
  return <div className={styles.picker} aria-label="Choose a vehicle">
    <form onSubmit={event => { event.preventDefault(); find(draft.trim()); }}>
      <label>Find vehicle <input value={draft} onChange={event => setDraft(event.target.value)} placeholder="VIN, stock, year, make or model" maxLength={500}/></label>
      <button type="submit">Search</button>
    </form>
    <label>Vehicle <select value={chosen} onChange={event => setChosen(event.target.value)} disabled={loading || !result?.items.length}>
      <option value="">{loading ? "Loading vehicles…" : "Select vehicle"}</option>
      {result?.items.map(item => <option key={item.id} value={item.id}>{label(item)}</option>)}
    </select></label>
    {row && selected.length <= 30 ? <a className={`${styles.button} ${styles.primary}`} href={inventoryFormsHrefWithSelection(row.vehicle.id, row.id, selected, packId)}>Open forms</a> : <button type="button" disabled>Open forms</button>}
    {result && result.totalPages > 1 && <div className={styles.pickerPages}><button type="button" disabled={result.page <= 1} onClick={() => find(search.query, result.page - 1)}>Previous</button><span>{result.page} / {result.totalPages}</span><button type="button" disabled={result.page >= result.totalPages} onClick={() => find(search.query, result.page + 1)}>Next</button></div>}
    <a href={localHref(fallback, "/vehicles/inventory/units")}>Inventory list</a>
    {failure && <small role="alert">{failure} <button type="button" onClick={() => find(search.query, search.page)}>Retry</button></small>}
    {!loading && !failure && !result?.items.length && <small role="status">No matching inventory vehicles. Try another search.</small>}
    {selected.length > 30 && <small role="alert">Select up to 30 forms before opening.</small>}
  </div>;
}
