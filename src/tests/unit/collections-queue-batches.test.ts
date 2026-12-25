import { describe, expect, it } from "vitest";
import { collectQueueBatches } from "@/features/collections/server/queue-batches";

describe("bounded Collections queue reads", () => {
  it("returns all records above the historical 10,000-row cap", async () => {
    const rows = Array.from({ length: 10_051 }, (_, i) => ({ id: String(i).padStart(6, "0"), visible: i % 2 === 0 }));
    let reads = 0;
    const result = await collectQueueBatches(async (after, limit) => {
      reads++;
      expect(limit).toBe(500);
      return rows.filter(row => !after || row.id > after).slice(0, limit);
    }, row => row.id);
    expect(result.length).toBe(rows.length);
    expect(new Set(result).size).toBe(rows.length);
    expect(result.at(-1)).toBe("010050");
    expect(reads).toBe(21);
  });

  it("does not return partial data when a subsequent read fails", async () => {
    await expect(collectQueueBatches(async (after) => {
      if (after) throw new Error("database unavailable");
      return [{ id: "a" }];
    }, row => row.id, 1)).rejects.toThrow("database unavailable");
  });

  it("detects a non-advancing cursor", async () => {
    await expect(collectQueueBatches(async () => [{ id: "a" }], row => row.id, 1)).rejects.toThrow("cursor did not advance");
  });
});
