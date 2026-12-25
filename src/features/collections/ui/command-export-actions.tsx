import type { ExportSheet, ExportTable } from "../domain/command-export";

export function CommandExportActions({ sheet, table, filters = {}, label }: { sheet: ExportSheet; table: ExportTable; filters?: Record<string, string>; label?: string }) {
  const href = (format: "csv" | "print") => `/api/collections/command-export?${new URLSearchParams({ ...filters, sheet, table, format })}`;
  return <span style={{ display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
    {label && <small>{label}</small>}
    <a href={href("csv")} aria-label={`Export ${label ?? table} CSV`}>CSV</a>
    <a href={href("print")} target="_blank" rel="noreferrer" aria-label={`Print ${label ?? table} (opens print view)`}>Print view</a>
  </span>;
}
