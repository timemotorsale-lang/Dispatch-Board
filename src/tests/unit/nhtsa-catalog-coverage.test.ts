import { describe, expect, it, vi } from "vitest";
vi.mock("@/server/db/client", () => ({ prisma: {} }));
import { inspectCatalogCoverage } from "@/server/vehicle-identification/nhtsa-catalog-coverage";
import { resolveCatalogModel } from "@/server/vehicle-identification/nhtsa-model-alias";
import type { getNhtsaPublicCatalog } from "@/server/vehicle-identification/nhtsa-public-catalog";
const vehicle = { id:"vehicle",vehicleNumber:"SYN",year:2018,make:"HONDA",model:"CLARITY",vin:null,vinState:"LEGACY_UNVERIFIED",specificationSnapshot:null,duplicateKey:null,mergedIntoVehicleId:null };
const stub = (count: number | null, stale = false) => vi.fn< typeof getNhtsaPublicCatalog >().mockImplementation(async input => ({
  modelMatch: resolveCatalogModel(input),
  manufacturerCommunications: { status: count === null ? "UNAVAILABLE" : stale ? "STALE" : "AVAILABLE", totalMatches: count, items:[],importedAt:null,sourceAsOf:null,sourceUrl:"https://www.nhtsa.gov",coverage:"Synthetic",truncated:false },
  investigations: { status:"AVAILABLE",totalMatches:0,items:[],importedAt:null,sourceAsOf:null,sourceUrl:"https://www.nhtsa.gov",coverage:"Synthetic",truncated:false }
}));
describe("catalog coverage review", () => {
  it("never guesses a curated model configuration", async () => {
    const result = await inspectCatalogCoverage(vehicle, stub(0));
    expect(result.state).toBe("CONFIGURATION_REQUIRED");
    expect(result.candidates).toHaveLength(3);
  });
  it("distinguishes no matches from unavailable and stale results", async () => {
    const v={...vehicle,model:"CIVIC"};
    expect((await inspectCatalogCoverage(v,stub(0))).state).toBe("NO_MATCH");
    expect((await inspectCatalogCoverage(v,stub(null))).state).toBe("SOURCE_UNAVAILABLE");
    expect(await inspectCatalogCoverage(v,stub(4,true))).toMatchObject({state:"MATCHED",stale:true,communications:4});
  });
  it("does not query incomplete vehicle identity", async () => {
    const lookup=stub(4);
    expect((await inspectCatalogCoverage({...vehicle,year:null},lookup)).state).toBe("IDENTITY_REQUIRED");
    expect(lookup).not.toHaveBeenCalled();
  });
});
