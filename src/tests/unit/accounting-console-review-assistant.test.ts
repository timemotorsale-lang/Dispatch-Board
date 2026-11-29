import { describe, expect, it, vi } from "vitest";
import { allocationReview, matchReview } from "@/lib/accounting-console/review-assistant";
import { emptyAccountingState, type AccountingBatch, type AccountingRow } from "@/lib/accounting-console/types";
import { rankReviewCandidates } from "@/server/accounting-console/review-provider";

const row = (id: string, kind: AccountingRow["kind"], description: string, options: Partial<AccountingRow> = {}): AccountingRow =>
  ({ id, kind, description, cents: -5431, accountId: "account-secret", date: "2025-12-15", sourceKey: "private-reference", status: "POSTED",
    batchIds: [kind === "BANK" ? "bank" : "wave"], ...options });
const batch = (id: string, kind: AccountingBatch["kind"]): AccountingBatch =>
  ({ id, kind, accountId: "account-secret", label: "private-label", from: "2025-12-01", to: "2025-12-31", at: "", digest: "", count: 2,
    openingCents: 0, endingCents: -5431 });
function fixture() {
  const state = emptyAccountingState();
  state.batches = [batch("bank", "BANK"), batch("wave", "WAVE")];
  state.rows = [
    row("source-private", "BANK", "North Metro Supply"), row("exact-private", "WAVE", "North Metro Supply"),
    row("other-private", "WAVE", "Another supplier"), row("used-private", "WAVE", "North Metro Supply"),
    row("future", "WAVE", "North Metro Supply", { date: "2025-12-25" }),
    row("wrong-sign", "WAVE", "North Metro Supply", { cents: 5431 }),
  ];
  state.matches.push({ id: "match", accountId: "account-secret", bankIds: [], bookIds: ["used-private"], processorIds: [], at: "", actor: "" });
  return state;
}
describe("accounting review assistant", () => {
  it("keeps ambiguous possibilities for human review and excludes previously matched or off-period evidence", () => {
    const state = fixture(), original = structuredClone(state);
    expect(matchReview(state, "source-private", "bank", "wave").map(item => item.id)).toEqual(["exact-private", "other-private"]);
    expect(state).toEqual(original);
    state.closes.push({ id: "signoff", accountId: "account-secret", from: "2025-12-01", to: "2025-12-31", bankBatchId: "bank", waveBatchId: "wave", status: "CLOSED", at: "", actor: "" });
    expect(matchReview(state, "source-private", "bank", "wave")).toEqual([]);
  });

  it("uses approvals, avoids future examples, and abstains on auction and transfer entries", () => {
    const state = fixture();
    state.rows.push(row("approved", "BANK", "North Metro Supply"), row("draft", "BANK", "North Metro Supply"),
      row("later", "BANK", "North Metro Supply", { date: "2025-12-31" }),
      row("auction", "BANK", "Manheim auction"), row("transfer", "BANK", "Transfer to savings"));
    for (const id of ["approved", "draft", "later"]) state.allocations.push({
      id, rowId: id, status: id === "draft" ? "DRAFT" : "CONFIRMED", at: "", createdBy: "",
      lines: [{ account: id === "approved" ? "Shop supplies" : "Do not use", cents: -5431 }],
    });
    expect(allocationReview(state, "source-private").candidates.map(item => item.label)).toEqual(["Shop supplies"]);
    expect(allocationReview(state, "auction")).toMatchObject({ candidates: [], notice: expect.stringContaining("vehicle") });
    expect(allocationReview(state, "transfer")).toMatchObject({ candidates: [], notice: expect.stringContaining("transfer") });
  });

  it("sends only anonymous features, requires every existing index, and stays local when disabled", async () => {
    const choices = matchReview(fixture(), "source-private", "bank", "wave");
    const env = { ACCOUNTING_AI_ENABLED: "true", ACCOUNTING_AI_API_KEY: "test-only", ACCOUNTING_AI_MODEL: "test-only" };
    const mock = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      expect(body.store).toBe(false);
      expect(body.tools).toEqual([]);
      expect(body.input).not.toMatch(/North|Metro|private|secret|5431|2025/);
      expect(JSON.parse(body.input).options.map((item: { i: number }) => item.i)).toEqual([0, 1]);
      return new Response(JSON.stringify({ status: "completed", output: [{ type: "message", content: [
        { type: "output_text", text: '{"order":[1,0]}' },
      ] }] }));
    });
    expect(await rankReviewCandidates("match", choices, {}, mock)).toMatchObject({ mode: "rules" });
    expect(mock).not.toHaveBeenCalled();
    const ranked = await rankReviewCandidates("match", choices, env, mock);
    expect(ranked.mode).toBe("ai");
    expect(ranked.candidates).toEqual([choices[1], choices[0]]);
    mock.mockResolvedValueOnce(new Response(JSON.stringify({ status: "completed", output: [{ type: "message", content: [
      { type: "output_text", text: '{"order":[0,0]}' },
    ] }] })));
    expect(await rankReviewCandidates("match", choices, env, mock)).toEqual({ candidates: choices, mode: "fallback" });
    mock.mockRejectedValueOnce(new Error("timeout"));
    expect(await rankReviewCandidates("match", choices, env, mock)).toEqual({ candidates: choices, mode: "fallback" });
  });
});
