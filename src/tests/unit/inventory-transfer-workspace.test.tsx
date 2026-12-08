import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { InventoryImportPausedNotice, InventoryTransferWorkspace } from "@/features/inventory/inventory-transfer-workspace";

it("opens the requested import or export workspace directly", () => {
  for (const mode of ["import", "export"] as const) {
    const markup = renderToStaticMarkup(<InventoryTransferWorkspace initialMode={mode} locations={[{ id: "lot", code: "TMS", name: "Lot" }]} />);
    expect(markup).toContain(mode === "import" ? "Choose spreadsheet" : "Download CSV");
    if (mode === "import") {
      expect(markup).toContain(".csv,.tsv,.xlsx");
      expect(markup).toContain("Spreadsheet import history");
    }
    expect(markup).not.toContain(mode === "import" ? "Download CSV" : "Choose spreadsheet");
  }
});
it("opens purchase import directly from its saved link", () => {
  const markup = renderToStaticMarkup(<InventoryTransferWorkspace initialMode="import" initialImportKind="documents" locations={[{ id: "lot", code: "TMS", name: "Lot" }]} />);
  expect(markup).toContain("Choose purchase file"); expect(markup).not.toContain("Choose spreadsheet");
  expect(markup).toContain("Import history"); expect(markup).toContain("Correction queue");
});

it("gives a paused import an actionable recovery path without an apply action", () => {
  const markup = renderToStaticMarkup(<InventoryImportPausedNotice reason="MASTER_DISABLED" />);
  expect(markup).toContain("The Vehicle Operations master switch is off.");
  expect(markup).toContain('href="/settings/vehicle-operations"');
  expect(markup).toContain('target="_blank"');
  expect(markup).toContain("Review import");
  expect(markup).not.toContain("Import ready rows");
});

it("offers mapped export files without advertising live publishing", () => {
  const locations = [{ id: "lot", code: "TMS", name: "Lot" }];
  const exportMarkup = renderToStaticMarkup(<InventoryTransferWorkspace locations={locations} />);
  for (const label of ["Inventory report", "Application handoff", "TSV spreadsheet", "JSON records", "Customize columns and headings"]) expect(exportMarkup).toContain(label);
  const website = renderToStaticMarkup(<InventoryTransferWorkspace locations={locations} initialDestination="website" />);
  expect(website).toContain("Choose approved snapshot");
  expect(website).toContain("Download website JSON");
  expect(website).not.toContain("Download CSV");
  for (const destination of ["google", "meta"] as const) {
    const markup = renderToStaticMarkup(<InventoryTransferWorkspace locations={locations} initialDestination={destination} />);
    expect(markup).toContain("Not connected");
    expect(markup).not.toContain("Download CSV");
  }
});
