import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SUPPLEMENTAL_HEADERS, SUPPLEMENTAL_TABLE_PROFILE, parseSupplemental } from "@/features/collections/import/supplemental";
import { readTable } from "@/features/collections/import/parse";
import { CollectionsError } from "@/features/collections/config/permissions";

const mocks = vi.hoisted(() => ({ user: vi.fn(), financial: vi.fn(), supplementary: vi.fn() }));
vi.mock("@/server/auth/current-user", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/features/collections/server/import-service", () => ({ previewCollectionsImport: mocks.financial, listCollectionsImports: vi.fn() }));
vi.mock("@/features/collections/server/supplemental-import-service", () => ({ previewSupplementalImport: mocks.supplementary }));
import { POST } from "@/app/api/collections/import/route";

const owner = { id: "synthetic-owner", name: "Test Owner", email: "test@example.test", isActive: true, roles: ["General Manager"], duties: {all: [], direct: [], roleDefaults: []} };
const row = (i: number) => [String(i),"2026-01-01",i < 274 ? "ACTIVE" : "CLOSED","Test","Signer","STOCK"+i,"2019","Example","Car","","100","2000","20","Monthly","999","","","","",""].join(",");
const csv = [SUPPLEMENTAL_HEADERS.join(","), ...Array.from({length:2215},(_,i) => row(i))].join("\n");
const upload = (content: string, name = "Active Accounts with Customer information Dec 21, 2026.csv", origin = "http://localhost") => {
  const form = new FormData();
  form.set("file", new File([content], name, {type:"text/csv"}));
  form.set("asOfDate","2026-12-21");
  return new Request("http://localhost/api/collections/import", {method:"POST", headers:{origin}, body:form});
};
describe("normal Collections upload route", () => {
  beforeEach(() => {
    vi.stubEnv("COLLECTIONS_MODULE","REVIEW");
    vi.resetAllMocks();
    mocks.user.mockResolvedValue(owner);
    mocks.financial.mockResolvedValue({runId:"financial",status:"PREVIEW",summary:{totalRows:274}});
    mocks.supplementary.mockImplementation(async (_actor, input) => {
      try {
        const rows = parseSupplemental(await readTable(input.bytes,input.fileName,SUPPLEMENTAL_TABLE_PROFILE),true);
        return {runId:"supplementary",status:"PREVIEW",summary:{total:rows.length}};
      } catch { throw new CollectionsError("Invalid supplementary report"); }
    });
  });
  afterEach(() => vi.unstubAllEnvs());
  it("routes 2,215 rows by headers and returns the supplementary preview identifier",async () => {
    const response = await POST(upload(csv, "Misleading financial export.csv"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({kind:"SUPPLEMENTARY",status:"PREVIEW",runId:"supplementary",summary:{total:2215}});
    expect(mocks.financial).not.toHaveBeenCalled();
    expect(mocks.supplementary).toHaveBeenCalledWith(owner,expect.objectContaining({asOfDate:"2026-12-21"}));
  });
  it("reopens an already saved supplementary report without offering a new financial preview",async () => {
    mocks.supplementary.mockResolvedValueOnce({runId:"saved",status:"COMMITTED",summary:{total:2215,matched:274,historical:1941,review:0}});
    const response = await POST(upload(csv));
    expect(await response.json()).toMatchObject({kind:"SUPPLEMENTARY",runId:"saved",status:"COMMITTED"});
    expect(mocks.financial).not.toHaveBeenCalled();
  });
  it("routes a genuine financial export even with a misleading supplementary filename",async () => {
    const content = readFileSync(join(process.cwd(),"src","features","collections","tests","fixtures","active-accounts.sample.csv"),"utf8");
    const response = await POST(upload(content));
    expect(await response.json()).toMatchObject({kind:"FINANCIAL",runId:"financial",status:"PREVIEW"});
    expect(mocks.supplementary).not.toHaveBeenCalled();
  });
  it("keeps malformed supplementary headers in the supplementary validator, including banner rows",async () => {
    const content = ["Report title",SUPPLEMENTAL_HEADERS.slice(0,19).join(","),row(0)].join("\n");
    const response = await POST(upload(content));
    expect(response.status).toBe(400);
    expect(mocks.financial).not.toHaveBeenCalled();
    expect(mocks.supplementary).toHaveBeenCalledOnce();
  });
  it("preserves unknown-report rejection from the financial validator",async () => {
    mocks.financial.mockResolvedValue({runId:"invalid",status:"FAILED",errors:[{message:"Missing required columns"}]});
    const response = await POST(upload("Unknown\nvalue"));
    expect(await response.json()).toMatchObject({kind:"FINANCIAL",status:"FAILED"});
    expect(mocks.supplementary).not.toHaveBeenCalled();
  });
  it("directs a printed All Customers report to CRM instead of creating a failed financial import", async () => {
    const response = await POST(upload("All Customers\nReport date\nCustomer report","Any filename.csv"));
    expect(await response.json()).toEqual({kind:"CRM_CUSTOMERS",destination:"/crm-next/customers/import"});
    expect(mocks.financial).not.toHaveBeenCalled();
    expect(mocks.supplementary).not.toHaveBeenCalled();
  });
  it("blocks collectors, unsigned requests and cross-origin uploads before any preview",async () => {
    mocks.user.mockResolvedValueOnce({...owner,roles:["Collections"]});
    expect((await POST(upload(csv))).status).toBe(403);
    mocks.user.mockResolvedValueOnce(null);
    expect((await POST(upload(csv))).status).toBe(401);
    expect((await POST(upload(csv,"test.csv","https://example.test"))).status).toBe(403);
    expect(mocks.financial).not.toHaveBeenCalled();
    expect(mocks.supplementary).not.toHaveBeenCalled();
  });
});
