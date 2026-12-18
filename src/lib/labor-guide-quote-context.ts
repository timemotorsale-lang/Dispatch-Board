export type LaborGuideDetails = {
  customer: string;
  vehicle: string;
  vin: string;
  concern: string;
  customerId?: string;
  vehicleId?: string;
};

export const emptyLaborGuideDetails: LaborGuideDetails = { customer: "", vehicle: "", vin: "", concern: "" };

export function normalizeLaborGuideDetails(value: unknown): LaborGuideDetails {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid quote details.");
  const data = value as Record<string, unknown>;
  const read = (key: string, max: number) => {
    if (typeof data[key] !== "string" || data[key].length > max) throw new Error("Check the customer and vehicle details.");
    return data[key].trim();
  };
  const details: LaborGuideDetails = {
    customer: read("customer", 200), vehicle: read("vehicle", 200), vin: read("vin", 17).toUpperCase(), concern: read("concern", 1200)
  };
  if (details.vin && !/^[A-HJ-NPR-Z0-9]{17}$/.test(details.vin)) throw new Error("Enter a full 17-character VIN, or leave it blank for a preliminary quote.");
  for (const key of ["customerId", "vehicleId"] as const) {
    if (data[key] === undefined) continue;
    if (typeof data[key] !== "string" || !data[key].trim() || data[key].length > 200) throw new Error("Invalid linked quote identity.");
    details[key] = data[key];
  }
  if (details.customerId && !details.customer || details.vehicleId && !details.vehicle) throw new Error("Select the linked customer and vehicle details.");
  return details;
}

export function quoteVehicleLabel(vehicle: { year?: number | null; make?: string | null; model?: string | null; vehicleNumber: string }) {
  return [vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(" ") || vehicle.vehicleNumber;
}

export function linkedQuoteMatchesOrder(details: LaborGuideDetails, order: { customer?: { id?: string } | null; vehicle: { id?: string } }) {
  return (!details.customerId || details.customerId === order.customer?.id) &&
    (!details.vehicleId || details.vehicleId === order.vehicle.id);
}
