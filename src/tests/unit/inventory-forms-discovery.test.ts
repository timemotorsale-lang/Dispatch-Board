import { describe, expect, it } from "vitest";
import { INVENTORY_FORMS, INVENTORY_FORM_PACKS } from "@/lib/inventory-forms-catalog";
import { dailyForms, groupPacks, isResource, issuerFallback, lifecycleGroup, LIFECYCLE_GROUPS, searchInventoryForms, validFavoriteIds } from "@/lib/inventory-forms-discovery";
describe("hybrid catalog discovery",()=>{
  it("keeps all canonical IDs reachable without duplicate records or directory clutter",()=>{
    expect(searchInventoryForms("","","","")).toEqual(INVENTORY_FORMS);
    expect(INVENTORY_FORMS.filter(f=>!isResource(f)).every(f=>LIFECYCLE_GROUPS.includes(lifecycleGroup(f) as typeof LIFECYCLE_GROUPS[number]))).toBe(true);
    expect(searchInventoryForms("PS2017","","","Minnesota").map(f=>f.id)).toContain("lien-release");
    expect(searchInventoryForms("NIADA","","","Industry").map(f=>f.id)).toContain("industry-niada");
  });
  it("bounds daily lists, preserves favorites and uses trusted role suggestions",()=>{
    const daily=dailyForms([],[]);
    expect(daily.length).toBeGreaterThanOrEqual(15);
    expect(daily.length).toBeLessThanOrEqual(25);
    expect(dailyForms(["Mechanic"],["mn-dealer-license"])[0].id).toBe("mn-dealer-license");
    expect(dailyForms(["Mechanic"],[]).map(f=>f.id)).toContain("diagnosis");
    expect(dailyForms([],[],true)[0].id).toBe("lifecycle-report");
    expect(validFavoriteIds(["key-tag","bad-id","key-tag","industry-niada",null])).toEqual(["key-tag"]);
  });
  it("groups all 23 packs exactly once without changing members",()=>{
    const packs=groupPacks(INVENTORY_FORM_PACKS).flatMap(x=>x.packs);
    expect(packs).toHaveLength(23);
    expect([...packs].sort((a,b)=>a.id.localeCompare(b.id))).toEqual([...INVENTORY_FORM_PACKS].sort((a,b)=>a.id.localeCompare(b.id)));
  });
  it("preserves inaccessible originals with a dealer guide recovery action",()=>{
    const f=INVENTORY_FORMS.find(x=>x.id==="mn-dealer-workers-comp")!;
    expect(issuerFallback(f)?.url).toContain("dvs-motor-vehicle-dealer-guide.pdf");
    expect(f.sourceKind).toBe("official-pdf");
  });
});
