import type { ReconBoardQuery } from "@/server/tms-recon/projection";

/** Navigation preference only: authorization and record scope remain server-owned. */
export function defaultReconRoleQuery(roles: readonly string[]): ReconBoardQuery {
  const has = (...names:string[]) => names.some(name=>roles.includes(name));
  if (has("General Manager","Executive Dealership Manager","Administrator")) return {};
  if (has("Vehicle Operations Lead","Inventory Manager","Service Department Manager","Service Manager")) return {vehicleType:"INVENTORY_RECON"};
  if (has("Mechanic","Technician")) return {mine:true};
  if (has("Office Manager","Operations Coordinator","Front Desk Operations Coordinator","Office / Front Desk Manager","Service Advisor")) return {vehicleType:"CUSTOMER_REPAIR",column:"CHECK_IN"};
  if (has("Marketing/Advertisement Manager","Marketing","Advertising","Lot/Detail")) return {vehicleType:"INVENTORY_RECON",column:"DETAIL"};
  return {};
}
