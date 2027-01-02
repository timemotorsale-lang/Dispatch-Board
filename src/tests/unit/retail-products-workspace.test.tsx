import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProductsWorkspace, parseProductPrice, referenceProducts } from "@/features/retail-dms/products-workspace";
import type { RetailWorkRow } from "@/features/retail-dms/home-model";

const row:RetailWorkRow={id:"d1",title:"Deal #100",date:"2027-01-01",timeLabel:"Today",action:"Continue",href:"/retail/deals/d1",productsHref:"/retail/deals/d1?tab=terms#optional-products"};
describe("Products workspace",()=>{
  it("opens a reference-only catalog without requiring a deal",()=>{
    const html=renderToStaticMarkup(<ProductsWorkspace dealRows={[]} store={false} canSeeStore={false}/>);
    expect(html).toContain("Catalog");
    expect(html).toContain("Reference only");
    expect(html).toContain("Remote start");
    expect(html).toContain("not available offers");
    expect(html).not.toContain("Add product");
    expect(html).not.toContain("Configure");
    expect(referenceProducts.length).toBeGreaterThan(20);
  });
  it("links to exact deal terms, excludes unsupported rows, and keeps scope",()=>{
    const html=renderToStaticMarkup(<ProductsWorkspace dealRows={[row,{...row,id:"d2",title:"Unsupported path",productsHref:undefined}]} store={true} canSeeStore={true} initialTab="deals"/>);
    expect(html).toContain(row.productsHref);
    expect(html).not.toContain("Unsupported path");
    expect(html).toContain("/retail?area=products&amp;view=store&amp;productsTab=deals");
    expect(html).toContain("/retail?area=products&amp;productsTab=deals");
  });
  it("gives an actionable empty state and does not expose store scope without permission",()=>{
    const html=renderToStaticMarkup(<ProductsWorkspace dealRows={[]} store={false} canSeeStore={false} initialTab="deals"/>);
    expect(html).toContain("No eligible active deals");
    expect(html).toContain("/crm-next/deals");
    expect(html).not.toContain("view=store");
  });
  it("describes after-sales as an administrative workflow, not a financial action",()=>{
    const html=renderToStaticMarkup(<ProductsWorkspace dealRows={[]} store={false} canSeeStore={false} initialTab="cancellations"/>);
    expect(html).toContain("does not cancel a contract or issue a refund");
    expect(html).not.toContain("New follow-up");
  });
  it("parses exact cents and rejects malformed or negative amounts",()=>{
    expect(parseProductPrice("123.45")).toBe(12345);
    expect(parseProductPrice("")).toBeNull();
    expect(parseProductPrice("0")).toBe(0);
    expect(()=>parseProductPrice("-1")).toThrow();
    expect(()=>parseProductPrice("1.001")).toThrow();
    expect(()=>parseProductPrice("1e2")).toThrow();
  });
});
