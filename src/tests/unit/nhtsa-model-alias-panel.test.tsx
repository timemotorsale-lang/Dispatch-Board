import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NhtsaPublicCatalogPanel } from "@/features/inventory/nhtsa-intelligence-panel";
import { getNhtsaSafetyIntelligence } from "@/server/vehicle-identification/nhtsa-safety";
import { getNhtsaPublicCatalog } from "@/server/vehicle-identification/nhtsa-public-catalog";

const identity = { year: 2018, make: "Honda", model: "Clarity" };
const fetcher = async () => Response.json({ results: [] });
const catalog: typeof getNhtsaPublicCatalog = input => getNhtsaPublicCatalog({ ...input, directory: "" }); // intentionally no disk dependency

describe("NHTSA catalog variant controls", () => {
  it("prompts for ambiguous configuration, with three choices and a disabled confirmation until selection", async () => {
    const intelligence = await getNhtsaSafetyIntelligence({ ...identity, fetcher, catalog });
    const html = renderToStaticMarkup(<NhtsaPublicCatalogPanel intelligence={intelligence} vehicleId="fixture" />);
    expect(html).toContain("Confirm vehicle configuration");
    expect(html).toContain("Plug-in hybrid (gasoline + electric)");
    expect(html).toContain("Battery electric");
    expect(html).toContain("Hydrogen fuel cell");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Confirm &amp; search/);
  });
  it("shows automatic source-model attribution and not a manual variant selector", async () => {
    const intelligence = await getNhtsaSafetyIntelligence({ ...identity, fetcher, catalog, verifiedConfiguration: "PHEV" });
    const html = renderToStaticMarkup(<NhtsaPublicCatalogPanel intelligence={intelligence} vehicleId="fixture" />);
    expect(html).toContain("CLARITY PLUG-IN HYBRID");
    expect(html).toContain("VIN-derived configuration");
    expect(html).not.toContain("Confirm vehicle configuration");
    expect(html).not.toContain("Change variant");
  });
  it("labels manual research separately and allows changing it", async () => {
    const intelligence = await getNhtsaSafetyIntelligence({ ...identity, fetcher, catalog, catalogVariant: "PHEV" });
    const html = renderToStaticMarkup(<NhtsaPublicCatalogPanel intelligence={intelligence} />);
    expect(html).toContain("Staff-confirmed research selection");
    expect(html).toContain("Change variant");
  });
});
