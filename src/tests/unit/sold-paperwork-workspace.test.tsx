import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DealDocumentWorkspace } from "@/features/sales-documents/deal-document-workspace";
import { closingChecklist } from "@/server/sales-documents/domain";
import type { SalesDocumentJacketView } from "@/server/sales-documents/service";

const requirement = (id: string, label: string, required = true): SalesDocumentJacketView["requirements"][number] => ({
  id, label, required, phase: "CLOSING", signed: false,
});
const proof = (type: string, reviewed: boolean) => ({
  id: type, type, fileName: `${type}.pdf`, reviewed, signed: false, source: "UPLOADED",
  versionId: type, contentType: "application/pdf", checksum: type,
});
function render(state: SalesDocumentJacketView["state"], canManage = true, canOpenAddendum = true, soldDraftId?: string) {
  const requirements = [requirement("title", "Title proof"), requirement("funds", "Funding proof"), requirement("trade", "Trade-in proof", false), requirement("lease", "Lease proof"), ...(soldDraftId ? [requirement("funding-proof", "Payment / funding proof")] : [])];
  const documents = [proof("funds", false), proof("lease", true)];
  const jacket = { id: "synthetic", pathway: "lease-to-own", state, phase: "CLOSING", requirements,
    documents, checklist: closingChecklist(requirements, documents, "CLOSING"), history: [] } as SalesDocumentJacketView;
  return renderToStaticMarkup(<DealDocumentWorkspace jacket={jacket} canManage={canManage} canOpenAddendum={canOpenAddendum}
    fullPage optionalChecklist soldDraftId={soldDraftId} checklistFooter={<div>Test finalize action</div>} onSaved={() => {}} onBusyChange={() => {}} />);
}

describe("post-sale paperwork checklist", () => {
  it("shows open work from saved evidence, prioritizing a reviewable upload over missing proof", () => {
    const html = render("WORKING");
    expect(html).toContain("Post-sale paperwork checklist");
    expect(html).toContain("2 to follow up · 1 if applicable · 1 resolved");
    expect(html).toContain("Review &amp; accept Funding proof");
    expect(html).toContain("Upload / scan Title proof");
    expect(html).toContain('<summary aria-label="More options for Title proof">More</summary>');
    expect(html).toContain("<summary>If applicable (1)</summary>");
    expect(html.indexOf("Test finalize action")).toBeLessThan(html.indexOf("Uploaded documents"));
    expect(html).toContain("View proof for Lease proof");
    expect(html).toMatch(/aria-label="Mark Title proof done"[^>]*disabled/);
    expect(html).toMatch(/aria-label="Mark Lease proof done"[^>]*checked/);
    expect(html.indexOf('id="paperwork-item-funds"')).toBeLessThan(html.indexOf('id="paperwork-item-title"'));
  });

  it("gives a finalized jacket a manager addendum path without editable document actions", () => {
    const html = render("CLOSED");
    expect(html).toContain("Open paperwork addendum");
    expect(html).toContain("2 to follow up");
    expect(html).not.toContain("Review &amp; accept Funding proof");
    expect(html).not.toContain("Upload / scan Title proof");
    expect(render("CLOSED", false)).toContain("Ask a manager to open an addendum");
    expect(render("CLOSED", true, false)).not.toContain("Open paperwork addendum");
  });

  it("allows payment check-off without any uploaded receipt and explains the distinction", () => {
    const html = render("WORKING", true, true, "sold-draft");
    expect(html).toContain("No upload required. This does not verify funding or post a payment.");
    expect(html).toMatch(/aria-label="Payment reviewed"(?![^>]*disabled)[^>]*>/);
    expect(html).toContain("Attach receipt (optional)");
    expect(html).toMatch(/aria-label="Mark Title proof done"(?![^>]*disabled)[^>]*>/);
    expect(html).toContain("Upload / scan Title proof");
    expect(render("CLOSED", true, true, "sold-draft")).toMatch(/aria-label="Payment reviewed"(?![^>]*disabled)[^>]*>/);
  });

  it("offers direct upload and notes on a finalized sold deal without the manager correction permission", () => {
    const html = render("CLOSED", false, false, "sold-draft");
    expect(html).toContain("Upload / scan Title proof");
    expect(html).toContain("Add note for Title proof");
    expect(html).toContain("The final packet stays unchanged");
    expect(html).not.toContain("Open addendum");
    expect(html).not.toContain("Upload needed");
    expect(html).not.toContain("More options");
    const held = render("UNWIND_PENDING", false, false, "sold-draft");
    expect(held).not.toContain("Upload / scan Title proof");
    expect(held).not.toContain("Add note for Title proof");
  });

  it("keeps the checklist readable but disallows addenda during unwind", () => {
    const html = render("UNWIND_PENDING");
    expect(html).toContain("Paperwork changes are paused during unwind review");
    expect(html).not.toContain("Open paperwork addendum");
  });
});
