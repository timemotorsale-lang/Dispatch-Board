type PriorityWorksheetRow = {
  id: string;
  ownerUserId: string | null;
  groupPosition: number | null;
  group: { id: string } | null;
  task: { assignedUser: { id: string } } | null;
};

export type PriorityWorksheet = "all" | "unassigned" | `staff:${string}`;

export function priorityOwnerId(row: PriorityWorksheetRow) {
  return row.task?.assignedUser.id ?? row.ownerUserId;
}

export function romanPriorityNumber(position: number): string {
  const digits = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]] as const;
  let result = "";
  for (const [value, digit] of digits) {
    while (position >= value) { result += digit; position -= value; }
  }
  return result;
}

/** Preserve the board's existing priority order and group positions across worksheet filters. */
export function dailyPriorityWorksheet<T extends PriorityWorksheetRow>(rows: T[], worksheet: PriorityWorksheet) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = row.group ? `group:${row.group.id}` : `row:${row.id}`;
    const items = groups.get(key) ?? [];
    items.push(row);
    groups.set(key, items);
  }
  const matches = (row: T) => worksheet === "all" || (worksheet === "unassigned" ? !priorityOwnerId(row) : worksheet === `staff:${priorityOwnerId(row)}`);
  return Array.from(groups, ([key, items], index) => ({
    key,
    rank: index + 1,
    group: items[0].group,
    items: [...items].sort((a, b) => (a.groupPosition ?? 0) - (b.groupPosition ?? 0))
      .map((row, i) => ({ row, label: items[0].group ? romanPriorityNumber((row.groupPosition ?? i) + 1) : String(index + 1) }))
      .filter(({ row }) => matches(row))
  })).filter(({ items }) => items.length > 0);
}
