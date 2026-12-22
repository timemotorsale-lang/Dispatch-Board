import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AccountDocumentHub, accountDocumentRows, filterAccountDocumentRows } from "@/features/collections/ui/account-document-hub";

const detail = { account: { id: "test/account" }, activeFlags: [], letters: [], insurance: null, permissions: { isAdmin: true } };

describe("Account document directory", () => {
  it("lists only implemented workflows and gates schedule navigation on recorded servicing data", () => {
    expect(accountDocumentRows(detail).map(row => row.id)).toEqual(["financial", "payoff", "payments", "generation-history", "insurance-policy", "insurance-proof", "letters"]);
    expect(accountDocumentRows(detail, true).map(row => row.id)).toContain("schedule");
    expect(accountDocumentRows(detail)[0].status).toBe("Internal review only");
    const html = renderToStaticMarkup(<AccountDocumentHub d={detail} financialHref="/collections/accounts/test/financial-documents?queue=tab%3DWORK" onOpen={() => {}} />);
    expect(html).toContain("/collections/accounts/test/financial-documents?queue=tab%3DWORK&amp;sheet=payments");
    expect(html).toContain("not an official statement");
    expect(html).toContain("Official receipts: financial system.");
    expect(html).not.toMatch(/dealercenter/i);
    expect(html).not.toContain("Open file");
  });

  it("keeps collectors and frozen accounts informed of the letter restriction", () => {
    const staff = { ...detail, permissions: { isAdmin: false } };
    expect(accountDocumentRows(staff).find(row => row.id === "letters")?.status).toBe("Review only — manager generates");
    const frozen = { ...detail, activeFlags: [{ type: "BANKRUPTCY" }] };
    expect(accountDocumentRows(frozen).find(row => row.id === "letters")?.status).toBe("Bankruptcy hold — review only");
    expect(accountDocumentRows(frozen).find(row => row.id === "bankruptcy")?.target).toEqual({ kind: "sheet", destination: "flags" });
  });

  it("opens only referenced attachment IDs and preserves draft notice status", () => {
    const recorded = { ...detail, insurance: { proofDocumentId: "proof/id", proofFileName: "Insurance.png" }, letters: [{ id: "letter", templateKey: "PRE_REPO_NOTICE", documentId: "letter/id", isDraftWording: true, sentAt: null, createdAt: "2026-12-20T12:00:00Z" }] };
    const rows = accountDocumentRows(recorded);
    expect(rows.find(row => row.id === "proof:proof/id")?.target).toEqual({ kind: "file", href: "/api/collections/accounts/test%2Faccount/documents/proof%2Fid" });
    expect(rows.find(row => row.id === "letter:letter")?.status).toBe("Draft wording");
    expect(filterAccountDocumentRows(rows, "draft", "Correspondence").map(row => row.id)).toContain("letter:letter");
    expect(filterAccountDocumentRows(rows, "  insurer  ", "Insurance").map(row => row.id)).toEqual(["insurance-proof"]);
    expect(filterAccountDocumentRows(rows, "impossible search term", "all")).toEqual([]);
  });
});
