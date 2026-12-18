import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "@/tests/helpers/render-with-app-router";
import { DealOperationalBadge, DealRowActions, DealRowStatus, type DealLibraryRow } from "@/features/crm-next/deal-row-controls";
const deal: DealLibraryRow = { id: "deal-one", draftId: "draft-one", draftRevision: 2, jacketId: "packet-one", customerName: "Sample Buyer", vehicleReference: "Toyota", pathway: "lease-to-own", status: "SOLD", stage: "Sold · paperwork pending", packetState: "WORKING", updatedAt: "2026-11-01T18:00:00Z", nextAction: "Signed lease agreement", documentChecklist: [{ id: "lease-agreement", phase: "CLOSING", label: "Signed lease agreement", status: "Signed copy needed" }] };
const noop = () => {};
const actions = (row = deal, canManage = false) => renderToStaticMarkup(<DealRowActions deal={row} canManage={canManage} disabled={false} archiveBusy={false} onOpen={noop} onDetails={noop} onArchive={noop} onLifecycle={noop} />);
describe("compact deal row controls", () => {
  it("offers documented departure confirmation to managers only when checkout is ready", () => {
    const drive: DealLibraryRow = { ...deal, pathway: "test-drive", status: "IN_PROGRESS", stage: "Ready to finalize", operationalStatus: { label: "Ready for checkout", tone: "warning" } };
    expect(actions(drive, true)).toContain("Confirm test drive out");
    expect(actions(drive, false)).not.toContain("Confirm test drive out");
    expect(actions({ ...drive, operationalStatus: { label: "Test drive out", tone: "active" } }, true)).toContain("Record return");
    expect(actions({ ...drive, operationalStatus: { label: "Test drive out", tone: "active" } }, true)).not.toContain("Confirm test drive out");
  });
  it("displays the operational badge independently of paperwork progress", () => {
    const drive: DealLibraryRow = { ...deal, pathway: "test-drive", status: "IN_PROGRESS", stage: "Checkout paperwork finalized", operationalStatus: { label: "Test drive out", tone: "active" } };
    expect(renderToStaticMarkup(<DealOperationalBadge deal={drive} />)).toContain('data-tone="active">Test drive out');
    expect(renderToStaticMarkup(<DealRowStatus deal={drive} onDetails={noop} />)).toContain("Checkout paperwork finalized");
    expect(renderToStaticMarkup(<DealOperationalBadge deal={deal} />)).toContain('data-tone="success">Sold');
  });
  it("offers an explicit pathway change for working and sold deals", () => {
    expect(actions({ ...deal, status: "IN_PROGRESS", stage: "Working" })).toContain("Change revenue pathway");
    expect(actions(deal)).toContain("Change revenue pathway");
  });
  it("opens full-page paperwork and keeps completion as a separate action", () => {
    const html = renderToStaticMarkup(<DealRowStatus deal={deal} onDetails={noop} />);
    expect(html).not.toContain('aria-haspopup="dialog"'); expect(html).not.toContain("<select");
    expect(html).toContain('href="/sales-documents?draftId=draft-one"');
    expect(html).toContain(">Pending Deal ");
    expect(html).toContain("requirementId=lease-agreement#deal-document-action");
    const markup = actions();
    expect(markup).toContain('data-completion="pending"'); expect(markup).toContain("Complete paperwork");
    expect(markup).toContain('role="menu"'); expect(markup).not.toContain("Mark sold");
  });
  it("keeps a sold deal without a packet out of the working deal editor", () => {
    const html = renderToStaticMarkup(<DealRowStatus deal={{ ...deal, jacketId: null, nextAction: "Start paperwork checklist" }} onDetails={noop} />);
    expect(html).toContain('href="/sales-documents?draftId=draft-one"');
    expect(html).not.toContain("/crm-next/deals/start");
  });
  it("opens the same editable draft when a packet is not linked and never creates a packet from the row", () => {
    const draft = { ...deal, jacketId: null, status: "IN_PROGRESS" as const };
    expect(renderToStaticMarkup(<DealRowStatus deal={draft} onDetails={noop} />)).toContain("/crm-next/deals/start?draftId=draft-one&amp;section=documents");
    expect(renderToStaticMarkup(<DealRowStatus deal={{ ...draft, status: "ARCHIVED" }} onDetails={noop} />)).not.toContain("section=documents");
    const readOnly = { ...draft, indicators: { canEdit: false } } as DealLibraryRow;
    expect(renderToStaticMarkup(<DealRowStatus deal={readOnly} onDetails={noop} />)).not.toContain("section=documents");
  });
  it("keeps the vehicle-use status control even before the booking is linked", () => {
    const rental = { ...deal, pathway: "daily-rental" };
    const html = renderToStaticMarkup(<DealRowStatus deal={rental} onDetails={noop} />);
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain("Open deal paperwork for");
  });
  it("keeps Continue primary for working deals and offers Mark sold within the action menu", () => {
    const html = actions({ ...deal, status: "IN_PROGRESS", stage: "Working" });
    const menu = html.indexOf('role="menu"');
    expect(html.indexOf(">Continue</button>")).toBeLessThan(menu);
    expect(html.indexOf(">Mark sold</button>")).toBeGreaterThan(menu);
    expect(html).toContain("Archive duplicate");
  });
  it("routes repairs to repair actions and keeps archived documents discoverable", () => {
    const repair: DealLibraryRow = { ...deal, pathway: "repairs", status: "IN_PROGRESS", stage: "Working" };
    expect(actions(repair)).toContain("Continue repair");
    expect(actions(repair)).toContain("Review repair handoff");
    const archived = actions({ ...repair, status: "ARCHIVED" }, true);
    expect(archived).toContain("Find repair documents");
    expect(archived).not.toContain("Change revenue pathway");
    expect(actions(repair, true)).not.toContain("Mark sold");
    expect(renderToStaticMarkup(<DealRowStatus deal={repair} onDetails={noop} />))
      .toContain("Estimate, authorization and closeout are recorded on the repair order.");
  });

  it("only offers manager correction and unwind actions to permitted viewers", () => {
    const finished = { ...deal, packetState: "CLOSED", stage: "Completed" };
    expect(renderToStaticMarkup(<DealRowStatus deal={finished} onDetails={noop} />)).toContain(">Sold · finalized ");
    expect(actions(finished)).not.toContain("Reopen for corrections");
    const html = actions(finished, true);
    expect(html).toContain("Reopen for corrections"); expect(html).toContain("Request unwind review");
    expect(html).toContain('role="separator"'); expect(html).not.toContain("Complete paperwork");
    expect(html).not.toContain("Continue deal");
  });
  it("keeps inactive deals available for review without edit, sold, reminder or loaner actions", () => {
    const html = actions({ ...deal, status: "ARCHIVED", stage: "Archived" }, true);
    expect(html).toContain("Open packet");
    for (const label of [">Continue", "Complete paperwork", "Mark sold", "Set deal reminder", "Issue loaner", "Archive duplicate", "Reopen for corrections"]) expect(html).not.toContain(label);
  });
  it("does not offer an inaccessible private draft as Continue", () => {
    const row = { ...deal, indicators: { canEdit: false } } as DealLibraryRow;
    const html = actions(row);
    expect(html).not.toContain("Continue deal"); expect(html).not.toContain("Complete paperwork");
    expect(html).toContain("Open packet");
  });
  it("keeps unwind reviews available for inspection without editing, selling or archiving them", () => {
    const html = actions({ ...deal, status: "PENDING", stage: "Unwind review pending", packetState: "UNWIND_PENDING" }, true);
    for (const label of ["Continue deal", "Complete paperwork", "Mark sold", "Archive duplicate"]) expect(html).not.toContain(label);
    expect(html).toContain("Open packet"); expect(html).toContain("Set deal reminder");
  });
});
