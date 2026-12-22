import { beforeAll, expect, it, describe, vi } from "vitest";
import { prisma } from "@/server/db/client";
import { SUPPLEMENTAL_HEADERS, SUPPLEMENTAL_PROFILE } from "@/features/collections/import/supplemental";
import { previewSupplementalImport, finishSupplementalImport, getSupplementalImport } from "@/features/collections/server/supplemental-import-service";
import { commitCollectionsImport, listCollectionsImports, previewCollectionsImport } from "@/features/collections/server/import-service";
import { createCollectionsTestOrg, RUN_COLLECTIONS_DB } from "./collections-helpers";
import { chicagoToday } from "@/features/collections/domain/money-dates";

const auth = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock("@/server/auth/current-user", () => auth);
import { POST as uploadReport } from "@/app/api/collections/import/route";
import { GET as readSupplementary, POST as finishSupplementary } from "@/app/api/collections/supplemental-import/route";

describe.skipIf(!RUN_COLLECTIONS_DB)("supplementary customer and vehicle import", () => {
  let ctx: Awaited<ReturnType<typeof createCollectionsTestOrg>>;
  let accountId: string;
  let before: unknown;
  const source = (status: string, identifier: string, stock: string, name = "Test") => [identifier,"2026-01-01",status,name,"Signer",stock,"2019","Example","Car","","100","2000","20","Monthly","999","","555-010-2222","","Example street",""];
  const bytes = (rows: string[][]) => new TextEncoder().encode([SUPPLEMENTAL_HEADERS.join(","), ...rows.map(r => r.join(","))].join("\n"));
  const fileName = "Details " + chicagoToday() + ".csv";
  beforeAll(async () => {
    ctx = await createCollectionsTestOrg();
    const account = await prisma.collectionAccount.create({data: { organizationId: ctx.organizationId, externalAccountId:"EXTERNAL", dealNumber:"123", contractDate:new Date("2026-01-01"), stockNumberRaw:"STOCK", buyerNameRaw:"Test Signer", amountDueCents:12345, totalBalanceCents:987654, daysPastDue:50, primaryPhone:"+15550100000" }});
    accountId = account.id; before = account;
  });
  it("archives a 2,215-row report independently and only records matched source evidence", async () => {
    const rows = [source("ACTIVE","STOCK","STOCK"), source("ACTIVE","unmatched","unmatched"), ...Array.from({length:2213},(_,i)=>source("CLOSED","H"+i,"S"+i))];
    const input = {fileName, bytes:bytes(rows)};
    await expect(previewCollectionsImport(ctx.owner,input)).rejects.toThrow(/supplementary/i);
    auth.getCurrentUser.mockResolvedValue(ctx.owner);
    const form = new FormData();
    form.set("file",new File([Buffer.from(input.bytes)],input.fileName,{type:"text/csv"}));
    const uploaded = await uploadReport(new Request("http://localhost/api/collections/import",{method:"POST",body:form}));
    expect(uploaded.status).toBe(200);
    const preview = await uploaded.json();
    expect(preview.kind).toBe("SUPPLEMENTARY");
    expect(preview.summary).toEqual({total:2215,matched:1,historical:2213,review:1});
    expect(await prisma.collectionAccountEvent.count({where:{accountId,type:"SUPPLEMENTAL_DETAILS_IMPORTED"}})).toBe(0);
    await expect(commitCollectionsImport(ctx.owner,preview.runId)).rejects.toThrow(/isn't available/);
    const confirmed = await finishSupplementary(new Request("http://localhost/api/collections/supplemental-import",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id:preview.runId,action:"commit"})}));
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toEqual(preview.summary);
    const reopened = await readSupplementary(new Request("http://localhost/api/collections/supplemental-import?id="+preview.runId));
    expect(reopened.status).toBe(200);
    expect(await reopened.json()).toMatchObject({status:"COMMITTED",summary:preview.summary});
    expect(await prisma.collectionAccount.findUnique({where:{id:accountId}})).toEqual(before);
    expect(await prisma.collectionAccountSnapshot.count({where:{organizationId:ctx.organizationId}})).toBe(0);
    expect(await prisma.collectionAccountEvent.count({where:{accountId,type:"SUPPLEMENTAL_DETAILS_IMPORTED"}})).toBe(1);
    expect(await listCollectionsImports(ctx.owner)).toEqual([]);
    expect((await getSupplementalImport(ctx.owner,preview.runId,"HISTORICAL",45)).rows.length).toBe(13);
    expect(await previewSupplementalImport(ctx.owner,input)).toMatchObject({runId:preview.runId,status:"COMMITTED",summary:preview.summary});
    expect(await prisma.collectionAccountEvent.count({where:{accountId,type:"SUPPLEMENTAL_DETAILS_IMPORTED"}})).toBe(1);
    expect(await prisma.collectionsImportRun.count({where:{organizationId:ctx.organizationId,profileKey:SUPPLEMENTAL_PROFILE}})).toBe(1);
    await expect(finishSupplementalImport(ctx.owner,preview.runId,"commit")).rejects.toThrow(/open supplementary/);
    expect((await prisma.collectionsImportRun.findUniqueOrThrow({where:{id:preview.runId}})).profileKey).toBe(SUPPLEMENTAL_PROFILE);
    const other = await createCollectionsTestOrg();
    await expect(getSupplementalImport(other.owner,preview.runId,"ALL",1)).rejects.toThrow(/not found/);
  });
  it("quarantines duplicate active matches and can cancel without changing accounts", async () => {
    const preview = await previewSupplementalImport(ctx.owner,{fileName,bytes:bytes([source("ACTIVE","123","STOCK"),source("ACTIVE","STOCK","STOCK")])});
    expect(preview.summary).toMatchObject({matched:0,review:2});
    await finishSupplementalImport(ctx.owner,preview.runId,"cancel");
    expect(await prisma.collectionAccount.findUnique({where:{id:accountId}})).toEqual(before);
  });
  it("rejects a changed match after preview", async () => {
    const preview = await previewSupplementalImport(ctx.owner,{fileName,bytes:bytes([source("ACTIVE","123","STOCK")])});
    await prisma.collectionAccount.update({where:{id:accountId},data:{stockNumberRaw:"CHANGED"}});
    await expect(finishSupplementalImport(ctx.owner,preview.runId,"commit")).rejects.toThrow(/matches changed/);
    expect(await prisma.collectionAccountEvent.count({where:{accountId,type:"SUPPLEMENTAL_DETAILS_IMPORTED"}})).toBe(1);
  });
});
