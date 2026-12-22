import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ServicingActivationScreen } from "@/features/collections/ui/servicing-activation-screen";
import type { ServicingActivationData } from "@/features/collections/server/servicing-activation";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const data: ServicingActivationData = { isAdmin: true, filter: "all", search: "", filtered: 2, page: 1, pages: 1, rows: [
  { id: "a", name: "Synthetic ready", dealNumber: "T1", accountType: "LEASE_TO_OWN", importedBalanceCents: 150000, missingImport: false, identity: "Linked", hasContract: true, batchHold: null, openPaymentReports: 2, readiness: { ready: false, canVerify: true, basis: "a".repeat(64), reason: "Manager verification required.", balanceCents: 150000, asOf: "2026-01-01", snapshotId: "snap" } },
  { id: "b", name: "Synthetic missing", dealNumber: "T2", accountType: "LEASE_TO_OWN", importedBalanceCents: 200000, missingImport: false, identity: "Not linked", hasContract: false, batchHold: null, openPaymentReports: 0, readiness: { ready: false, canVerify: false, reason: "Set up contract.", basis: null, balanceCents: null, asOf: null, snapshotId: null } }
] };
describe("activation work queue", () => {
  it("shows exact opening balance, pending reports and select controls only for eligible accounts", () => {
    const html = renderToStaticMarkup(<ServicingActivationScreen data={data}/>);
    expect(html).toContain("Reconciled opening $1,500.00");
    expect(html).toContain("2 open");
    expect(html).toContain('aria-label="Review Synthetic ready"');
    expect(html).not.toContain('aria-label="Review Synthetic missing"');
    expect(html).not.toContain("Confirm 2 accounts");
  });
  it("shows only read-only paths to collectors", () => {
    const html = renderToStaticMarkup(<ServicingActivationScreen data={{ ...data, isAdmin: false }}/>);
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain("Prepare contract");
    expect(html).toContain("View account");
  });
});
