export const dailyPriorityLimits = { title: 120, vehicle: 250, summary: 500, items: 20 } as const;
export const dailyPriorityFocusSource = "DAILY_PRIORITY";
export const myStartDayHref = "/vehicles/coo-workbook/effectiveness-pilot?workbookScope=MY#start-the-day";
export const focusStepLimits = { count: 8, length: 180 } as const;

export function normalizeFocusSteps(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > focusStepLimits.count) throw new Error("Steps must be a list of up to 8 items.");
  return value.map((step) => {
    if (typeof step !== "string" || step.trim().length > focusStepLimits.length) throw new Error("Each step must be text of 180 characters or fewer.");
    return step.trim();
  }).filter(Boolean);
}

export function normalizeDailyPriorityGroup(value: Record<string, unknown>) {
  function read(field: unknown, max: number, message: string, required = true) {
    if (typeof field !== "string" || field.trim().length > max || (required && !field.trim())) {
      throw new Error(message);
    }
    return field.trim();
  }

  const { title, vehicle, summary, items } = dailyPriorityLimits;
  const name = read(value.title, title, `Enter a priority name of up to ${title} characters.`);
  if (!Array.isArray(value.items) || value.items.length < 1 || value.items.length > items) {
    throw new Error(`Add between 1 and ${items} work items.`);
  }
  return {
    title: name,
    items: value.items.map((item: unknown, i: number) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`Check work item ${i + 1}.`);
      const row = item as Record<string, unknown>;
      return {
        vehicle: read(row.vehicle ?? "", vehicle, `Keep the vehicle on item ${i + 1} within ${vehicle} characters.`, false),
        summary: read(row.summary, summary, `Enter work to do on item ${i + 1}, up to ${summary} characters.`)
      };
    })
  };
}
