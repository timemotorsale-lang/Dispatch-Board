import { describe, expect, it } from "vitest";
import { getCutoverReadiness, saveCutoverEvidence } from "@/features/collections/server/cutover-readiness";
import { createCollectionsTestOrg, RUN_COLLECTIONS_DB } from "./collections-helpers";
import { prisma } from "@/server/db/client";

describe.skipIf(!RUN_COLLECTIONS_DB)("Parallel-run policy readiness", () => {
  it("records, reloads, retries and withdraws evidence without changing financial authority", async () => {
    const org = await createCollectionsTestOrg();
    const first = await getCutoverReadiness(org.owner);
    expect(first.locked).toBe(true);
    expect(first.systemOfRecord).toBe("DEALERCENTER");
    expect(first.topics[0].status).toBe("MISSING");
    const input = { topic: "LEDGER_POLICY", action: "RECORD", reviewer: "Synthetic Accountant", reference: "Synthetic review #1", reviewedDate: first.today, findings: "Reviewed the test policy.", policyFingerprint: first.policy.fingerprint, previousId: null, confirmed: true };
    const saved = await saveCutoverEvidence(org.owner, input);
    expect(await saveCutoverEvidence(org.owner, input)).toMatchObject({ id: saved.id });
    expect((await getCutoverReadiness(org.owner)).topics[0].status).toBe("RECORDED");
    await expect(saveCutoverEvidence(org.owner, { ...input, findings: "Different stale evidence" })).rejects.toThrow(/another review/i);
    const withdrawn = await saveCutoverEvidence(org.owner, { ...input, action: "WITHDRAW", findings: "Evidence has been withdrawn.", previousId: saved.id });
    expect(withdrawn.id).not.toBe(saved.id);
    const final = await getCutoverReadiness(org.owner);
    expect(final.topics[0].status).toBe("WITHDRAWN"); expect(final.topics[0].history).toHaveLength(2);
    expect(final.systemOfRecord).toBe("DEALERCENTER");
    expect(final.reconciliation.gate.met).toBe(false);
    expect(await prisma.collectionAccount.count({ where: { organizationId: org.organizationId } })).toBe(0);
    const other = await createCollectionsTestOrg();
    expect((await getCutoverReadiness(other.owner)).topics[0].history).toEqual([]);
  });
});
