import { describe, expect, it } from "vitest";
import { reconIntakeReturn, reconEstablishmentHref } from "@/lib/recon-intake-return";

describe("recon intake return context", () => {
  it("preserves only the exact vehicle check-in and nested source context", () => {
    const url = "/vehicles/repair-orders?intakeSource=INVENTORY_RECON&vehicleId=v1&returnTo=%2Frecon-board";
    expect(reconIntakeReturn(url, "v1")).toBe(url);
    expect(reconEstablishmentHref("v1", url)).toBe(`/vehicles/v1/intake?${new URLSearchParams({ returnTo: url })}`);
  });
  it.each(["https://example.test", "//example.test", "/vehicles/repair-orders?intakeSource=INVENTORY_RECON&vehicleId=v2", "/vehicles/repair-orders?intakeSource=INVENTORY_RECON&vehicleId=v1&vehicleId=v2", "/vehicles/repair-orders?intakeSource=CUSTOMER&vehicleId=v1"])("rejects an unrelated return %s", url => {
    expect(reconIntakeReturn(url, "v1")).toBeUndefined();
  });
});
