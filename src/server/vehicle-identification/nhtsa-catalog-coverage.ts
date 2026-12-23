import { prisma } from "@/server/db/client";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import type { AuthenticatedUser } from "@/server/auth/store";
import { isGeneralManager } from "@/server/policies/access";
import { getNhtsaPublicCatalog, loadNhtsaCatalogCoverageIndex } from "./nhtsa-public-catalog";
import { catalogModelVariants, resolveCatalogModel, verifiedCatalogConfiguration } from "./nhtsa-model-alias";

export type CoverageState = "MATCHED" | "NO_MATCH" | "CONFIGURATION_REQUIRED" | "IDENTITY_REQUIRED" | "SOURCE_UNAVAILABLE";
type CoverageVehicle = { id: string; vehicleNumber: string; year: number | null; make: string | null; model: string | null; vin: string | null; vinState: string; specificationSnapshot: unknown; duplicateKey: string | null; mergedIntoVehicleId: string | null };
export async function inspectCatalogCoverage(vehicle: CoverageVehicle, lookup = getNhtsaPublicCatalog) {
  const base = { id: vehicle.id, vehicleNumber: vehicle.vehicleNumber, year: vehicle.year, make: vehicle.make, model: vehicle.model };
  if (!vehicle.year || !vehicle.make?.trim() || !vehicle.model?.trim()) return { ...base, state: "IDENTITY_REQUIRED" as CoverageState, sourceModel: null, communications: null, investigations: null, stale: false, candidates: [] as string[] };
  const identity = { year: vehicle.year, make: vehicle.make, model: vehicle.model };
  const verifiedConfiguration = verifiedCatalogConfiguration(identity, vehicle);
  const catalog = await lookup({ ...identity, verifiedConfiguration });
  const c = catalog.manufacturerCommunications, i = catalog.investigations;
  const available = c.totalMatches !== null && i.totalMatches !== null;
  const state: CoverageState = catalog.modelMatch.status === "CONFIRM_VARIANT" ? "CONFIGURATION_REQUIRED" : !available ? "SOURCE_UNAVAILABLE" : c.totalMatches! + i.totalMatches! > 0 ? "MATCHED" : "NO_MATCH";
  return { ...base, state, sourceModel: catalog.modelMatch.sourceModel, communications: c.totalMatches, investigations: i.totalMatches, stale: c.status === "STALE" || i.status === "STALE", candidates: catalogModelVariants(identity).map(v => v.sourceModel) };
}

export async function getCatalogCoverage(actor: AuthenticatedUser, page: number, search = "") {
  if (!isGeneralManager(actor)) throw new Error("Management access required.");
  const pageSize = 25;
  const where = { organizationId: INITIAL_ORGANIZATION.id, mergedIntoVehicleId: null, status: "ACTIVE" as const };
  const query = search.trim().slice(0,100);
  const filtered = query ? { ...where, OR: [{ vehicleNumber: { contains: query, mode: "insensitive" as const } }, { make: { contains: query, mode: "insensitive" as const } }, { model: { contains: query, mode: "insensitive" as const } }, ...(/^\d{4}$/.test(query) ? [{year:Number(query)}] : [])] } : where;
  const select = { id: true, vehicleNumber: true, year: true, make: true, model: true, vin: true, vinState: true, specificationSnapshot: true, duplicateKey: true, mergedIntoVehicleId: true } as const;
  const [total, indexedVehicles, index, vehicles] = await Promise.all([
    prisma.vehicle.count({ where: filtered }), prisma.vehicle.findMany({where,select,orderBy:{id:"asc"},take:5000}), loadNhtsaCatalogCoverageIndex(), prisma.vehicle.findMany({ where: filtered, orderBy: [{ vehicleNumber: "asc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize,
      select })
  ]);
  const rows: Awaited<ReturnType<typeof inspectCatalogCoverage>>[] = [];
  for (let offset = 0; offset < vehicles.length; offset += 4) rows.push(...await Promise.all(vehicles.slice(offset, offset + 4).map(v => inspectCatalogCoverage(v))));
  const counts: Record<CoverageState,number> = { MATCHED:0,NO_MATCH:0,CONFIGURATION_REQUIRED:0,IDENTITY_REQUIRED:0,SOURCE_UNAVAILABLE:0 };
  for (const v of indexedVehicles) {
    if (!v.year || !v.make?.trim() || !v.model?.trim()) { counts.IDENTITY_REQUIRED++; continue; }
    const identity = {year:v.year,make:v.make,model:v.model}; const match = resolveCatalogModel({...identity,verifiedConfiguration:verifiedCatalogConfiguration(identity,v)});
    if (match.status === "CONFIRM_VARIANT") { counts.CONFIGURATION_REQUIRED++; continue; }
    const found = index.match({...identity,model:match.sourceModel});
    if (found.communications === null || found.investigations === null) counts.SOURCE_UNAVAILABLE++; else if (found.communications || found.investigations) counts.MATCHED++; else counts.NO_MATCH++;
  }
  return { total, rows, page, pageSize, indexed: {counts, scanned:indexedVehicles.length, capped:indexedVehicles.length===5000, stale:index.stale}, query };
}
