import { describe, expect, it } from "vitest";
import { dailyPriorityWorksheet, romanPriorityNumber } from "@/lib/daily-priority-worksheet";

describe("Daily Priority worksheets", () => {
  const group = { id: "repairs" };
  const rows = [
    { id: "a", group, groupPosition: 0, ownerUserId: null, task: null },
    { id: "standalone", group: null, groupPosition: null, ownerUserId: "eli", task: null },
    { id: "c", group, groupPosition: 2, ownerUserId: "eli", task: { assignedUser: { id: "brock" } } },
    { id: "b", group, groupPosition: 1, ownerUserId: "eli", task: null }
  ];
  it("numbers groups in board order, sorts their subtasks by original position", () => {
    const sections = dailyPriorityWorksheet(rows, "all");
    expect(sections.map(({ rank }) => rank)).toEqual([1, 2]);
    expect(sections[0].items.map(({ row, label }) => [row.id, label])).toEqual([["a", "i"], ["b", "ii"], ["c", "iii"]]);
    expect(sections[1].items.map(({ label }) => label)).toEqual(["2"]);
  });
  it("filters by the effective owner while preserving original numbers and the unassigned pool", () => {
    expect(dailyPriorityWorksheet(rows, "staff:eli").map(({ items }) => items.map(({ row }) => row.id))).toEqual([["b"], ["standalone"]]);
    expect(dailyPriorityWorksheet(rows, "staff:brock")[0].items[0]).toMatchObject({ row: { id: "c" }, label: "iii" });
    expect(dailyPriorityWorksheet(rows, "unassigned")[0].items.map(({ row }) => row.id)).toEqual(["a"]);
    expect(dailyPriorityWorksheet(rows, "staff:unknown")).toEqual([]);
  });
  it("uses lowercase Roman labels through the full twenty-item composer limit", () => {
    expect([1, 4, 9, 14, 19, 20].map(romanPriorityNumber)).toEqual(["i", "iv", "ix", "xiv", "xix", "xx"]);
  });
});
