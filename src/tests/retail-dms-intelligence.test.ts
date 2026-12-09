import { describe, expect, it } from "vitest";
import { retailReportPermissions } from "@/server/retail-dms/intelligence-access";
import { ageReview, businessCalendar, effectiveEventDay, inventoryClocks, projectedFinancials } from "@/server/retail-dms/intelligence-domain";

const day = businessCalendar("America/Chicago");
const at = (date: string) => new Date(date + "T12:00:00Z");
const cost = (amountCents: number, category = "ACQUISITION", status = "INCURRED") => ({ amountCents, category, status, currency: "USD" });

describe("Retail manager measures", () => {
  it("uses the local calendar across DST and reports custody by actual delivery", () => {
    expect(day(new Date("2026-03-09T05:05:00Z")) - day(new Date("2026-03-08T05:55:00Z"))).toBe(2);
    const entry = new Date("2026-12-07T12:00:00Z");
    expect(effectiveEventDay("COMPLETE_DELIVERY", { occurredAt: "2026-12-07T02:00:00Z" }, entry, day)).toBe(day(entry) - 1);
    expect(effectiveEventDay("AUTHORIZE_SALE", {}, entry, day)).toBeNull();
  });
  it("pauses the frontline clock through recon and preserves continuity through a same-stage edit", () => {
    const start = (version: number, fromStage: string | null, toStage: string, date: string) => ({ version, fromStage, toStage, occurredAt: at(date) });
    const events = [
      start(1, null, "TRANSPORTATION", "2026-11-01"),
      start(2, "TRANSPORTATION", "FRONTLINE_READY", "2026-11-02"),
      start(3, "FRONTLINE_READY", "RECONDITIONING", "2026-11-05"),
      start(4, "RECONDITIONING", "FRONTLINE_READY", "2026-11-07"),
      start(5, "FRONTLINE_READY", "FRONTLINE_READY", "2026-11-08"),
    ];
    expect(inventoryClocks(events, "FRONTLINE_READY", at("2026-11-09"), day)).toEqual({ transport: 1, recon: 2, frontline: 5, streak: 2 });
    expect(inventoryClocks(events.slice(1), "FRONTLINE_READY", at("2026-11-09"), day)).toBeNull();
    expect(inventoryClocks([], "FRONTLINE_READY", at("2026-11-09"), day)).toBeNull();
  });
  it("assigns both edges of every disposition band", () => {
    const pairs = [[0,15],[16,30],[31,45],[46,60],[61,90],[91,200]];
    expect(new Set(pairs.map(([a]) => ageReview(a))).size).toBe(6);
    for (const [a,b] of pairs) expect(ageReview(a)).toBe(ageReview(b));
  });
  it("uses net price once and separates unconfirmed cost observations", () => {
    const items = [cost(850000), cost(65000,"TRANSPORT"), cost(120000,"RECONDITIONING"), cost(15000,"FEES"), cost(10000,"CARRYING")];
    expect(projectedFinancials(items,1499500).projectedGrossCents).toBe(449500);
    expect(projectedFinancials(items,1449500).projectedGrossCents).toBe(399500);
    expect(projectedFinancials([],1449500).recordedCostCents).toBeNull();
    expect(projectedFinancials([...items,cost(4500,"FEES","ESTIMATED")],1449500).projectedGrossCents).toBeNull();
    expect(projectedFinancials(items,null).projectedGrossCents).toBeNull();
  });
});

describe("retail report permissions", () => {
  const manager = { id: "manager", email: "manager@local.test", isActive: true, name: "Manager", roles: ["General Manager"], duties: { all: [], direct: [], roleDefaults: [] } };
  const grant = { effect: "ALLOW" as const, capability: "INVENTORY_UNIT_VIEW", locationId: "store", validFrom: at("2026-01-01"), validTo: null };
  it("honors owner-scoped grants on each record", () => {
    const p = retailReportPermissions(manager, [{ ...grant, constraints: { ownResourcesOnly: true } }], "store", at("2026-12-08"));
    expect(p.inventory()).toBe(false);
    expect(p.inventory("manager")).toBe(true);
    expect(p.inventory("other")).toBe(false);
  });
  it("denies a derived financial measure when its price or cost field is restricted", () => {
    for (const [capability, field] of [["INVENTORY_UNIT_VIEW","exactPriceCents"],["INVENTORY_COST_VIEW","amountCents"]]) {
      const p = retailReportPermissions(manager, [{ ...grant, capability, effect: "DENY", constraints: { fieldAllowlist: [field] } }], "store", at("2026-12-08"));
      expect(p.financial("manager")).toBe(false);
    }
  });
});
