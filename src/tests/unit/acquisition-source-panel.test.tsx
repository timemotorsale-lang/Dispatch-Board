import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AcquisitionSourcePanel } from "@/features/inventory/acquisition-source-panel";
import { SOURCE_FORMS } from "@/lib/acquisition-source-details";

describe("compact auction acquisition details", () => {
  it("keeps just the Auction name visible and all additional fields collapsed by default", () => {
    const html = renderToStaticMarkup(<AcquisitionSourcePanel source="AUCTION" onChange={vi.fn()}/>);
    const [primary, disclosure] = html.split("<details");
    expect(primary).toContain("Auction name");
    expect(disclosure).toContain("Additional auction details");
    expect(disclosure.split(">")[0]).not.toMatch(/\bopen\b/);
    for (const field of SOURCE_FORMS.AUCTION.fields.filter(f=>f.key!=="auctionName")) {
      expect(primary).not.toContain(field.label);
      expect(disclosure).toContain(field.label);
    }
    expect(disclosure).not.toContain("Auction name");
  });
  it("retains recorded auction information and counts only populated additional fields", () => {
    const html = renderToStaticMarkup(<AcquisitionSourcePanel source="AUCTION" value={{source:"AUCTION",fields:{auctionName:"Manheim",lotRun:"A-41",invoice:"I-123",fees:"  "}}} onChange={vi.fn()}/>);
    const [primary, disclosure] = html.split("<details");
    expect(primary).toContain('value="Manheim"');
    expect(disclosure).toContain('value="A-41"');
    expect(disclosure).toContain('value="I-123"');
    expect(disclosure).toContain("2 entered");
  });
  it("preserves read-only controls and other acquisition workflows", () => {
    const html = renderToStaticMarkup(<AcquisitionSourcePanel source="AUCTION" disabled onChange={vi.fn()}/>);
    expect((html.match(/disabled=""/g)||[]).length).toBe(SOURCE_FORMS.AUCTION.fields.length);
    for (const source of ["DIRECT_PURCHASE","CONSIGNMENT","TRADE","DEALER_TRANSFER","OTHER"]) {
      const other = renderToStaticMarkup(<AcquisitionSourcePanel source={source} onChange={vi.fn()}/>);
      expect(other).toMatch(/<details[^>]*\bopen=""/);
      expect(other).not.toContain("Additional auction details");
    }
  });
});
