import { describe, expect, it } from "vitest";
import { matchSupplemental, parseSupplemental, supplementalSummary, SUPPLEMENTAL_HEADERS, SUPPLEMENTAL_TABLE_PROFILE, type MatchAccount } from "@/features/collections/import/supplemental";
import { readTable } from "@/features/collections/import/parse";

const account: MatchAccount = { id:"account", dealNumber:"42", contractDate:new Date("2026-01-01"), stockNumberRaw:"STK", buyerNameRaw:"Test Signer", vin:"VINTEST", vehicle:null, archivedAt:null, closedStatus:null, missingFromImportAt:null };
const row = (identifier="42", status="ACTIVE", vin="VINTEST") => [identifier,"2026-01-01",status,"Test","Signer","STK","2020","Example","Auto",vin,"100","2000","20","Monthly","500","","","","",""];
const parse = (rows: string[][]) => parseSupplemental({headers:[...SUPPLEMENTAL_HEADERS],rows},true);
describe("supplementary report",()=>{
  it("accepts either matching deal or stock identifier with corroborating signer and stock",()=>{
    for(const id of ["42","STK"]) expect(matchSupplemental(parse([row(id)]),[account])[0]).toMatchObject({disposition:"MATCHED",accountId:"account"});
    expect(matchSupplemental(parse([row("43")]),[account])[0].disposition).toBe("REVIEW");
  });
  it("isolates non-active, unknown statuses, duplicate active matches, VIN conflicts and closed accounts",()=>{
    const rows = parse([row("42","CLOSED"),row("42","WRONG"),row("42","ACTIVE","different"),row("42"),row("STK")]);
    expect(supplementalSummary(matchSupplemental(rows,[account]))).toEqual({total:5,historical:1,review:4,matched:0});
    expect(matchSupplemental(parse([row(), row("42","ACTIVE","CONFLICT")]),[account]).every(r => r.disposition === "REVIEW")).toBe(true);
    expect(matchSupplemental(parse([row()]),[{...account,closedStatus:"CLOSED"}])[0].disposition).toBe("REVIEW");
    expect(matchSupplemental(parse([row()]),[account,{...account,id:"ambiguous"}])[0].disposition).toBe("REVIEW");
  });
  it("rejects truncated and ambiguous headers, accepts banner rows",async()=>{
    expect(()=>parse([row().slice(0,5)])).toThrow(/columns/);
    expect(()=>parseSupplemental({headers:[...SUPPLEMENTAL_HEADERS,"Account Status"],rows:[row()]})).toThrow(/unique/);
    const bytes=new TextEncoder().encode(["Customer Information",SUPPLEMENTAL_HEADERS.join(","),row().join(",")].join("\n"));
    expect(parseSupplemental(await readTable(bytes,"report.csv",SUPPLEMENTAL_TABLE_PROFILE),true)).toHaveLength(1);
  });
});
