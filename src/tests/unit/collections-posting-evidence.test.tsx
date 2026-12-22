import type { Prisma } from "@prisma/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { parsePostingEvidence, postingEvidenceKey, readPostingEvidence } from "@/features/collections/domain/posting-evidence";
import { savePostingEvidence } from "@/features/collections/server/posting-verification";
import { PostingEvidenceControl, PostingQueue } from "@/features/collections/ui/posting-verification";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const evidence = { postedDate: "2026-12-19", reference: "DC-123", note: "Checked the payment entry and amount" };
const input = { ...evidence, verified: "true" };
const today = "2026-12-20";

describe("DealerCenter posting evidence", () => {
  it("requires an actual non-future date, a reference and explicit confirmation", () => {
    expect(parsePostingEvidence(input, today)).toEqual(evidence);
    expect(() => parsePostingEvidence({ ...input, postedDate: "2026-12-21" }, today)).toThrow(/posting date/);
    expect(() => parsePostingEvidence({ ...input, postedDate: "2026-02-31" }, today)).toThrow(/posting date/);
    expect(() => parsePostingEvidence({ ...input, reference: " " }, today)).toThrow(/reference/);
    expect(() => parsePostingEvidence({ ...input, note: "ok" }, today)).toThrow(/what you verified/);
    expect(() => parsePostingEvidence({ ...input, verified: false }, today)).toThrow(/Confirm/);
    expect(readPostingEvidence({ reference: "x" })).toBeNull();
  });

  it("writes a scoped append-only event exactly once on an identical retry", async () => {
    const create = vi.fn();
    const findFirst = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ after: evidence });
    const db = { collectionAccountEvent: { findFirst, create } } as unknown as Prisma.TransactionClient;
    const request = { organizationId: "org", accountId: "account", actorId: "manager", kind: "recovery-payment" as const, recordId: "payment", evidence };
    expect(await savePostingEvidence(db, request)).toBe(true);
    expect(await savePostingEvidence(db, request)).toBe(false);
    await expect(savePostingEvidence(db, { ...request, evidence: { ...evidence, reference: "different" } })).rejects.toThrow(/already saved/);
    expect(findFirst).toHaveBeenCalledWith({ where: { organizationId: "org", accountId: "account", type: "DMS_POSTING_EVIDENCE", reason: postingEvidenceKey("recovery-payment", "payment") }, select: { after: true } });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({ organizationId: "org", accountId: "account", userId: "manager", type: "DMS_POSTING_EVIDENCE", reason: "recovery-payment:payment", after: evidence }) });
  });

  it("shows a manager-only evidence form and retains the actual saved statement", () => {
    const props = { accountId: "a", kind: "chargeoff" as const, recordId: "c", status: "APPROVED" };
    const approved = renderToStaticMarkup(<PostingEvidenceControl {...props} canVerify />);
    expect(approved).toContain("Source reference");
    expect(approved).toContain("no transaction or balance change");
    const collector = renderToStaticMarkup(<PostingEvidenceControl {...props} canVerify={false} />);
    expect(collector).toContain("Awaiting manager verification");
    expect(collector).not.toContain("Save verification");
    const saved = renderToStaticMarkup(<PostingEvidenceControl {...props} canVerify evidence={{ ...evidence, verifiedAt: "2026-12-20T12:00:00Z", verifiedBy: "m" }} />);
    expect(saved).toContain("DC-123");
    expect(saved).not.toContain("Save verification");
  });

  it("keeps manually reviewed import discrepancies visible in the open queue", () => {
    const account = { accountId: "a", name: "Test Customer", dealNumber: "T-1", amountCents: 1000, description: "Fee", createdAt: "2026-12-20T12:00:00Z", evidence: { ...evidence, verifiedAt: "2026-12-20T12:00:00Z", verifiedBy: "manager" } };
    const html = renderToStaticMarkup(<PostingQueue data={{ canVerify: true, rows: [
      { ...account, kind: "adjustment-review", recordId: "fee", status: "NOT_FOUND_IN_IMPORT" },
      { ...account, kind: "chargeoff", recordId: "chargeoff", status: "APPROVED", description: "Verified charge-off" }
    ] }} />);
    expect(html).toContain("Open / import exceptions (1)");
    expect(html).toContain("Not corroborated by import");
    expect(html).toContain("import discrepancy remains");
    expect(html).not.toContain("Verified charge-off");
  });
});
