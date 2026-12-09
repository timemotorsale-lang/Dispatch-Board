import { describe, expect, it } from "vitest";
import { paperworkRows, savedPromises, tradeWorksheet, workbenchAction } from "@/features/retail-dms/workbench-model";
import { closingChecklist, type JacketDocument } from "@/server/sales-documents/domain";
import type { SalesDocumentJacketView } from "@/server/sales-documents/service";

const base = { id: "draft/?one", status: "IN_PROGRESS", history: [], termsError: "", canReadPaperwork: true, rows: [] };
const agreement = { id: "agreement", label: "Agreement", required: true, signed: true, phase: "CLOSING" as const };
const proof: JacketDocument = { id: "f", type: "agreement", signed: false, reviewed: true, source: "GENERATED",
  versionId: "v1", checksum: "fixture", fileName: "test.pdf", contentType: "application/pdf" };
function checklist(documents: JacketDocument[]) {
  return paperworkRows({ id: "jacket", documents, checklist: closingChecklist([agreement], documents, "CLOSING") } as SalesDocumentJacketView);
}

describe("Retail Deal Workbench", () => {
  it("resumes the encoded saved draft and sends invalid terms to its editor", () => {
    expect(workbenchAction(base).href).toBe("/crm-next/deals/start?draftId=draft%2F%3Fone");
    expect(workbenchAction({ ...base, tradeBlocker: "Review the trade VIN." }).href).toContain("&section=terms");
  });
  it("uses source document and signature evidence and the exact requirement", () => {
    const rows = checklist([proof]);
    expect(rows[0]).toMatchObject({ state: "Generated", needsAction: true });
    expect(workbenchAction({ ...base, rows }).href).toBe("/sales-documents?jacketId=jacket&requirementId=agreement#deal-document-action");
    expect(checklist([{ ...proof, signed: true, source: "UPLOAD" }])[0]).toMatchObject({ state: "Signed and reviewed", needsAction: false });
    expect(checklist([])[0].state).toBe("Missing");
  });
  it("preserves the manager handoff on packet mismatch and hides restricted actions", () => {
    expect(workbenchAction({ ...base, packetError: "Packet mismatch" }).href).toBeNull();
    expect(workbenchAction({ ...base, status: "SOLD", canReadPaperwork: false }).href).toBeNull();
    expect(workbenchAction({ ...base, status: "ARCHIVED" }).href).toBe("#deal-history");
  });
  it("distinguishes negative trade equity, missing evidence and malformed amounts", () => {
    const fixture = (values: Record<string, string>) => ({ "retail-sale:cashSaleFacts": values });
    expect(tradeWorksheet({}, "retail-sale")).toBeNull();
    expect(tradeWorksheet(fixture({ tradeAllowance: "3000", tradePayoff: "4200" }), "retail-sale"))
      .toMatchObject({ equity: "-$1,200.00", blockers: ["Review the trade VIN."] });
    expect(tradeWorksheet(fixture({ tradeAllowance: "broken" }), "retail-sale")?.equity).toBeNull();
    expect(tradeWorksheet(fixture({ tradeAllowance: "3000" }), "bhph")).toBeNull();
  });
  it("keeps a written promise distinct from fulfillment", () => {
    expect(savedPromises({ "retail-sale:cashSaleFacts": { promises: "Replace mirror", promiseDue: "2026-12-18" } }, "retail-sale"))
      .toEqual({ text: "Replace mirror", due: "2026-12-18" });
    expect(savedPromises({}, "retail-sale")).toBeNull();
  });
});
