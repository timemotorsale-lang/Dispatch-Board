import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ACCOUNT_FORM_CATALOG, PACKET_FORM_KINDS, filterFormCatalog, packetBlockReason } from "@/features/collections/domain/account-form-catalog";
import { AccountFormsLibrary, libraryDestination } from "@/features/collections/ui/account-forms-library";
import { AccountDocumentHub } from "@/features/collections/ui/account-document-hub";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const data = { accountId: "test/account", name: "Synthetic account", refs: "Deal #TEST", vehicle: null, hasContract: false, hasUsableSchedule: false, canUpload: true, total: 51, page: 1, pageSize: 50, documents: [{ id: "proof/id", fileName: "test.pdf", documentType: "COLLECTIONS_ACCOUNT_DOCUMENT", source: "MANUAL_UPLOAD", createdAt: "2026-12-20T00:00:00.000Z", sizeBytes: 100, contentType: "application/pdf", storageVersion: 1 }] };
const props = { data, accountPath: "/collections/accounts/test%2Faccount", contextQuery: "queue=tab%3DWORK", libraryHref: "/collections/accounts/test%2Faccount/document-library?queue=tab%3DWORK" };

describe("Collections Document Library catalog and navigation", () => {
  it("contains only supported packet keys and does not offer legal notices as printable packets", () => {
    const packet = ACCOUNT_FORM_CATALOG.filter(form => form.destination.kind === "packet");
    expect(packet.map(form => form.destination.kind === "packet" && form.destination.key).sort()).toEqual([...PACKET_FORM_KINDS].sort());
    expect(ACCOUNT_FORM_CATALOG.filter(form => form.type === "Legal / authorization").every(form => form.destination.kind === "pending")).toBe(true);
    expect(filterFormCatalog({ search: "  payoff ", category: "Payments", type: "Report", common: true }).map(form => form.id)).toEqual(["payoff"]);
    expect(packetBlockReason(packet.find(form => form.id === "schedule")!, false)).toContain("contract");
    expect(packetBlockReason(packet.find(form => form.id === "account-summary")!, false)).toBeNull();
  });

  it("exposes real account-context links and only eligible packet selection controls", () => {
    const html = renderToStaticMarkup(<AccountFormsLibrary {...props} />);
    for (const text of ["Forms catalog", "Account files", "Custom templates", "Preview selected", "Customer issuance locked", "approve the customer-facing coupon format", "Contract setup needed", "A manager can record the signed servicing contract in the account ledger.", "Review company templates", "Review contract setup"]) expect(html).toContain(text);
    expect(html).toContain('aria-label="Select Account summary"');
    expect(html).toMatch(/aria-label="Select Servicing payment schedule"[^>]*disabled/);
    expect(html).not.toContain('aria-label="Select Default / right-to-cure notice"');
    expect(libraryDestination(props.accountPath, props.contextQuery, { kind: "financial", sheet: "payoff" })).toBe(`${props.accountPath}/financial-documents?queue=tab%3DWORK&sheet=payoff`);
    expect(libraryDestination(props.accountPath, props.contextQuery, { kind: "account", view: "recovery", sheet: "letters" })).toContain("view=recovery&sheet=letters");
    expect(html).toContain(`href="${props.accountPath}?queue=tab%3DWORK&amp;view=ledger&amp;sheet=contract"`);
  });

  it("enables contract-backed internal packets once a contract exists while retaining customer issuance controls", () => {
    const html = renderToStaticMarkup(<AccountFormsLibrary {...props} data={{ ...data, hasContract: true, hasUsableSchedule: true }} />);
    for (const title of ["Servicing payment schedule", "Account ledger history", "Reversed transaction history"]) {
      expect(html).toContain(`aria-label="Select ${title}"`);
      expect(html).not.toMatch(new RegExp(`aria-label="Select ${title}"[^>]*disabled`));
    }
    expect(html).not.toContain("Contract setup needed");
    expect(html).toContain("Review schedule");
    expect(html).toContain(`href="${props.accountPath}?queue=tab%3DWORK&amp;view=ledger&amp;sheet=schedule"`);
    expect(html).toContain("Customer issuance locked");
    expect(html).not.toContain('aria-label="Select Default / right-to-cure notice"');
  });
  it("does not offer a schedule packet with a contract but no usable current schedule", () => {
    const html = renderToStaticMarkup(<AccountFormsLibrary {...props} data={{ ...data, hasContract: true }} />);
    expect(html).toMatch(/aria-label="Select Servicing payment schedule"[^>]*disabled/);
    expect(html).not.toMatch(/aria-label="Select Account ledger history"[^>]*disabled/);
    expect(html).toContain("Schedule review needed");
    expect(html).toContain("view=ledger&amp;sheet=schedule");
  });

  it("lists private account files using authorized account URLs, with pagination and upload", () => {
    const html = renderToStaticMarkup(<AccountFormsLibrary {...props} initialTab="files" />);
    expect(html).toContain("/api/collections/accounts/test%2Faccount/documents/proof%2Fid");
    expect(html).toContain("Upload to account");
    expect(html).toContain("tab=files&amp;page=2");
    expect(html).toContain("51 account files");
    expect(renderToStaticMarkup(<AccountFormsLibrary {...props} data={{ ...data, canUpload: false }} initialTab="files" />)).not.toContain("Upload to account");
  });

  it("exposes the full library from the existing account documents section", () => {
    const html = renderToStaticMarkup(<AccountDocumentHub d={{ account: { id: data.accountId }, activeFlags: [], letters: [], insurance: null, permissions: {} }} financialHref="/finance" libraryHref={props.libraryHref} onOpen={() => {}} />);
    expect(html).toContain("Open Document Library / Print Forms");
    expect(html).toContain("tab=files");
    expect(html).toContain("tab=exchange");
  });

  it("exposes account templates and a locked document exchange workspace", () => {
    const templates = renderToStaticMarkup(<AccountFormsLibrary {...props} initialTab="templates" />);
    expect(templates).toContain("Company document templates");
    expect(templates).toContain("not permission to deliver");
    const exchange = renderToStaticMarkup(<AccountFormsLibrary {...props} initialTab="exchange" />);
    expect(exchange).toContain("Document requests &amp; delivery");
    expect(exchange).toContain("Portal uploads, external delivery and electronic signature are locked");
    expect(exchange).not.toContain("Send now");
  });
});
