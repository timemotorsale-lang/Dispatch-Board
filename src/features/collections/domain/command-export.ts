import { CollectionsError } from "../config/permissions";
import { FINANCIAL_PERIODS, PAYMENT_GROUPS } from "./command-financial";
import { RISK_BUCKETS, RISK_DESTINATIONS } from "./command-risk";

const tables = {
  portfolio: ["aging", "mix"],
  operations: ["priorities", "evidence"],
  overview: ["summary"],
  payments: ["summary", "records"],
  performance: ["staff", "records"],
  risk: ["trend", "matrix", "migration", "vintage", "recovery"]
} as const;
export type ExportSheet = keyof typeof tables;
export type ExportTable = (typeof tables)[ExportSheet][number];
export type ExportCell = string | number | null | undefined;
export type CommandExportReport = { title: string; scope: string; period: string; coverage: string; notes: string; headers: string[]; rows: ExportCell[][] };
const MAX_EXPORT_ROWS = 50_000;

/** Unknown, repeated and incompatible criteria fail closed, not a silently broader export. */
export function parseCommandExport(params: URLSearchParams) {
  const read = (key: string) => {
    const values = params.getAll(key);
    if (values.length > 1) throw new CollectionsError("Choose a single export filter.");
    return values[0];
  };
  const sheet = read("sheet") as ExportSheet, table = read("table") as ExportTable, format = read("format");
  if (!Object.hasOwn(tables, sheet) || !(tables[sheet] as readonly string[]).includes(table) || !(format === "csv" || format === "print")) throw new CollectionsError("Choose a supported Collections report and format.");
  const allowed = new Set(["sheet", "table", "format"]);
  if (sheet === "payments" || sheet === "performance") {
    ["period", "from", "to", sheet === "payments" ? "detail" : "staff"].forEach(key => allowed.add(key));
  } else if (sheet === "operations" && table === "evidence") allowed.add("detail");
  else if (sheet === "risk" && table === "migration") ["riskFrom", "riskTo", "riskQ"].forEach(key => allowed.add(key));
  for (const key of params.keys()) if (!allowed.has(key)) throw new CollectionsError("The selected export filter isn't supported.");
  const period = read("period"), from = read("from"), to = read("to"), detail = read("detail"), staff = read("staff"), riskFrom = read("riskFrom"), riskTo = read("riskTo"), riskQ = read("riskQ");
  if (sheet === "payments" || sheet === "performance") {
    if (!FINANCIAL_PERIODS.some(([key]) => period === key) || (period !== "custom" && (from !== undefined || to !== undefined))) throw new CollectionsError("Choose a valid export date period.");
    if (sheet === "payments" && (!detail || detail !== "all" && !PAYMENT_GROUPS.some(([key]) => detail === key) || table === "summary" && detail !== "all")) throw new CollectionsError("Choose a valid payment evidence filter.");
    if (sheet === "performance" && (!staff || staff.length > 150 || table === "staff" && staff !== "all")) throw new CollectionsError("Choose a valid staff filter.");
  }
  if (sheet === "operations" && table === "evidence" && detail !== "payments-due" && detail !== "promises-due") throw new CollectionsError("Choose installment or promise evidence.");
  if (sheet === "risk" && table === "migration" && (!RISK_BUCKETS.some(key => key === riskFrom) || !RISK_DESTINATIONS.some(key => key === riskTo) || (riskQ?.length ?? 0) > 150)) throw new CollectionsError("Choose a valid migration cell and search.");
  return { sheet, table, format, period, from, to, detail, staff, riskFrom, riskTo, riskQ };
}

export function checkCommandExport(report: CommandExportReport) {
  if (report.rows.length > MAX_EXPORT_ROWS) throw new CollectionsError("This export exceeds 50,000 records. Narrow the selected report and try again; nothing was partially exported.", 409);
  if (report.rows.some(row => row.length !== report.headers.length)) throw new Error("Invalid report row shape.");
  return report;
}
const esc = (value: ExportCell) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
/** No scripts or external assets. A separate print-ready report contains the complete filtered table. */
export function commandPrintHtml(report: CommandExportReport) {
  checkCommandExport(report);
  const header = report.headers.map(h => `<th scope="col">${esc(h)}</th>`).join("");
  const rows = report.rows.map(row => `<tr>${row.map(value => `<td>${esc(value)}</td>`).join("")}</tr>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(report.title)}</title><style>body{font:14px system-ui,sans-serif;color:#182537;margin:24px}h1{font-size:22px;margin-bottom:8px}p{margin:6px 0}table{border-collapse:collapse;width:100%;margin-top:18px}th,td{border-bottom:1px solid #c7cdd5;text-align:left;padding:5px 7px;overflow-wrap:anywhere}th{background:#eef2f6}thead{display:table-header-group}tr{break-inside:avoid}small{display:block;margin-top:12px} @media print {body{margin:0;font-size:10px}.screen{display:none} @page{size:landscape;margin:12mm}}</style></head><body><h1>${esc(report.title)}</h1><p>${esc(report.scope)} | ${esc(report.period)}</p><p>Coverage: ${esc(report.coverage)} | ${report.rows.length} matching records</p><p>${esc(report.notes)}</p><p class="screen">Use your browser's Print command (Ctrl+P).</p><table><thead><tr>${header}</tr></thead><tbody>${rows || `<tr><td colspan="${report.headers.length}">No matching records. See evidence coverage above.</td></tr>`}</tbody></table><small>Time Motor Sales · Collections reporting · Confidential staff information</small></body></html>`;
}
