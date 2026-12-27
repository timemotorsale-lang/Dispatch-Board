import type { ReconBoardQuery } from "@/server/tms-recon/projection";

export type BoardView = "board" | "list";
export type SavedReconView = { name: string; query: ReconBoardQuery; view: BoardView };
const maxViews = 12;

// Search terms can contain customer information. Save reusable operational filters, not search text.
export function savedViewQuery(input: unknown): ReconBoardQuery {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const row = input as Record<string, unknown>;
  const query: ReconBoardQuery = {};
  if (row.vehicleType === "INVENTORY_RECON" || row.vehicleType === "CUSTOMER_REPAIR") query.vehicleType = row.vehicleType;
  if (["RAPID", "FULL", "CUSTOMER_REPAIR", "UNCLASSIFIED"].includes(row.lane as string)) query.lane = row.lane as ReconBoardQuery["lane"];
  if (["CHECK_IN", "APPROVAL", "REPAIR", "COSMETIC", "DETAIL", "QC_PHOTOS", "DONE"].includes(row.column as string)) query.column = row.column as ReconBoardQuery["column"];
  if (typeof row.owner === "string" && /^[a-zA-Z0-9_-]{1,120}$/.test(row.owner)) query.owner = row.owner;
  for (const key of ["mine", "overdue", "parts", "approval", "vendor", "qc", "recent"] as const) if (row[key] === true) query[key] = true;
  if (row.promise === "today" || row.promise === "overdue" || row.promise === "any") query.promise = row.promise;
  if (["PROMISES", "QUICK_TURN", "PARTS_READY", "APPROVALS", "NEAR_COMPLETION", "CRITICAL"].includes(row.focus as string)) query.focus = row.focus as ReconBoardQuery["focus"];
  if (["SAME_DAY", "D1_2", "D3_5", "D6_10", "D11_15", "D16_30", "OVER_30", "UNKNOWN"].includes(row.age as string)) query.age = row.age as ReconBoardQuery["age"];
  if (typeof row.queue==="string" && /^(open|blocked|overdue|completed|approvals|qc-review|needs-attention|stalled|at-risk|ready-to-assign|ready-for-qc|stage-overdue|promise-overdue|promise-due-today|safety-qc|waiting-parts|delayed-vendor|stage:(CHECK_IN|APPROVAL|REPAIR|COSMETIC|DETAIL|QC_PHOTOS|DONE)|tone:(success|active|warning|danger|pending|vendor))$/.test(row.queue)) query.queue=row.queue as ReconBoardQuery["queue"];
  if (["priority","vehicle","stage-age","due","owner"].includes(row.sort as string)) query.sort=row.sort as ReconBoardQuery["sort"];
  return query;
}
export function readSavedViews(raw: string | null): SavedReconView[] {
  try {
    const items: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(items)) return [];
    const result: SavedReconView[] = [];
    for (const item of items.slice(0, maxViews)) {
      if (!item || typeof item.name !== "string" || !item.name.trim() || item.name.length > 40 || !["board", "list"].includes(item.view)) continue;
      if (!result.some(v => v.name.toLowerCase() === item.name.trim().toLowerCase())) result.push({ name: item.name.trim(), query: savedViewQuery(item.query), view: item.view });
    }
    return result;
  } catch { return []; }
}
export function saveReconView(views: SavedReconView[], name: string, query: ReconBoardQuery, view: BoardView): SavedReconView[] {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 40) throw new Error("Enter a view name of 1-40 characters.");
  const existing = views.findIndex(item => item.name.toLowerCase() === trimmed.toLowerCase());
  const entry = { name: trimmed, query: savedViewQuery(query), view };
  if (existing >= 0) return views.map((item, i) => i === existing ? entry : item);
  if (views.length >= maxViews) throw new Error("Remove a saved view before adding another.");
  return [...views, entry];
}
// Only a short matching fingerprint is stored, not the search URL or its text.
export function positionKey(url: string) {
  let hash = 2166136261;
  for (const char of url) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(36);
}
export type BoardPosition = { key: string; at: number; x: number; windowY: number; ancestors: number[]; collapsed: Record<string, boolean>; expandedCards?: string[] };
export function readBoardPosition(raw: string | null, key: string, now: number): BoardPosition | null {
  try {
    const p = JSON.parse(raw ?? "null");
    if (!p || p.key !== key || !Number.isFinite(p.at) || p.at > now || now - p.at > 60 * 60 * 1000) return null;
    const safe = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0 && x < 10_000_000;
    if (!safe(p.x) || !safe(p.windowY) || !Array.isArray(p.ancestors) || p.ancestors.length > 30 || !p.ancestors.every(safe)) return null;
    const collapsed: Record<string,boolean> = {};
    for (const lane of ["RAPID","FULL","CUSTOMER_REPAIR","UNCLASSIFIED","INVENTORY_RECON"]) if (typeof p.collapsed?.[lane] === "boolean") collapsed[lane] = p.collapsed[lane];
    const expandedCards = Array.isArray(p.expandedCards) ? p.expandedCards.filter((id: unknown): id is string => typeof id === "string" && /^[a-z0-9]{1,10}$/.test(id)).slice(0,100) : undefined;
    return { key, at: p.at, x: p.x, windowY: p.windowY, ancestors: p.ancestors, collapsed, ...(expandedCards ? { expandedCards } : {}) };
  } catch { return null; }
}

export function browserPositionTime() { return Date.now(); }

// Only presentation keys are persisted. Vehicle identity and the next action
// are always visible and are intentionally not adjustable columns.
export const RECON_LIST_COLUMNS = [
  ["repairOrder","Repair order"],["vehicleType","Vehicle type"],["stage","Stage"],
  ["owner","Owner"],["location","Actual location"],["stageAge","Time in stage"],
  ["due","Due date"],["totalAge","Total order age"],["lastProgress","Last recorded progress"],
  ["blockers","Blockers"],
] as const;
export type ReconListColumn=typeof RECON_LIST_COLUMNS[number][0];
export const DEFAULT_RECON_LIST_COLUMNS:readonly ReconListColumn[] = ["repairOrder","vehicleType","stage","owner","location","stageAge","due"];
export function normalizeListColumns(value:unknown):ReconListColumn[] {
  if(!Array.isArray(value))return [...DEFAULT_RECON_LIST_COLUMNS];
  const keys=new Set<string>(RECON_LIST_COLUMNS.map(([key])=>key));
  return [...new Set(value.filter((key):key is ReconListColumn=>typeof key==="string"&&keys.has(key)))];
}
export function readListColumns(raw:string|null):ReconListColumn[] {
  try{return normalizeListColumns(JSON.parse(raw??"null"));}catch{return [...DEFAULT_RECON_LIST_COLUMNS];}
}
export function moveListColumn(columns:readonly ReconListColumn[],key:ReconListColumn,direction:-1|1):ReconListColumn[] {
  const next=[...columns],index=next.indexOf(key),target=index+direction;
  if(index<0||target<0||target>=next.length)return next;
  [next[index],next[target]]=[next[target],next[index]];
  return next;
}
