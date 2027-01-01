import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VehicleMarketingWorkspace } from "@/features/inventory/vehicle-marketing-workspace";
import { MARKETING_CHANNELS, isFreeMarketingChannel } from "@/lib/inventory-marketing-catalog";

describe("vehicle marketing workspace", () => {
  it("offers genuinely free and separately priced dealer destinations", () => {
    expect(MARKETING_CHANNELS.filter(isFreeMarketingChannel).map(channel => channel.id)).toEqual(expect.arrayContaining(["website", "cars", "bestcarfinder", "autofire", "google-business", "facebook", "instagram", "nextdoor", "tiktok", "youtube"]));
    expect(MARKETING_CHANNELS.filter(isFreeMarketingChannel).map(channel => channel.id)).not.toContain("craigslist");
    expect(new Set(MARKETING_CHANNELS.map(channel => channel.id)).size).toBe(MARKETING_CHANNELS.length);
  });
  it("does not invent a listing state before the authoritative response arrives", () => {
    const markup = renderToStaticMarkup(<VehicleMarketingWorkspace vehicleId="v1" title="2020 Example" color="Blue" mileage="100 mi" stock="123" media={null} active={true} canOpenPricing={false} onOpenMedia={()=>{}} onOpenPricing={()=>{}} onDirtyChange={()=>{}} />);
    expect(markup).toContain("Marketing &amp; Merchandising");
    expect(markup).toContain("Loading marketing workspace");
    expect(markup).not.toContain("Release readiness verified");
    expect(markup).not.toContain("Copy approved listing");
  });
});
