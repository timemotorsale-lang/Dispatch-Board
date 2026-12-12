export type RetailWorkRow = {
  id: string;
  title: string;
  context?: string;
  owner?: string;
  date: string;
  scheduledDay?: string;
  timeLabel: string;
  action: string;
  href: string;
};

export function groupRetailWork(rows: RetailWorkRow[], today: string, recentIds: string[], expanded = false) {
  const unique = [...new Map(rows.map(row => [row.id, row])).values()];
  const todayRows = unique.filter(row => row.scheduledDay === today)
    .sort((a, b) => a.date.localeCompare(b.date));
  const handled = new Set(todayRows.map(row => row.id));
  const recent = recentIds.flatMap(id => {
    const row = unique.find(item => item.id === id);
    if (!row || handled.has(id)) return [];
    handled.add(id);
    return [row];
  }).slice(0, expanded ? 10 : 3);
  const recentShown = new Set(recent.map(row => row.id));
  const todayIds = new Set(todayRows.map(row => row.id));
  const progress = unique.filter(row => !todayIds.has(row.id) && !recentShown.has(row.id));
  return [
    { heading: "Today", rows: expanded ? todayRows : todayRows.slice(0, 5) },
    { heading: "In progress", rows: expanded ? progress : progress.slice(0, 5) },
    { heading: "Recently opened", rows: recent },
  ];
}
