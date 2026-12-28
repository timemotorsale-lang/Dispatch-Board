import { describe, expect, it } from "vitest";
import { readBoardPosition, readSavedViews, saveReconView, positionKey, readListColumns, moveListColumn, DEFAULT_RECON_LIST_COLUMNS, savedViewQuery } from "@/features/tms-recon/board-preferences";
describe("Recon browser preferences",()=>{
  it("saves only allowed filter fields, without search text or arbitrary URLs",()=>{
    const views=saveReconView([],"Parts",{q:"private VIN",parts:true,lane:"FULL",mine:true},"list");
    expect(views).toEqual([{name:"Parts",query:{parts:true,lane:"FULL",mine:true},view:"list"}]);
    expect(readSavedViews(JSON.stringify([{name:"Parts",query:{q:"private",parts:true,lane:"bad",owner:"javascript:alert(1)"},view:"board"}]))).toEqual([{name:"Parts",query:{parts:true},view:"board"}]);
    expect(readSavedViews("broken")).toEqual([]);
  });
  it("updates an existing named view without duplicates",()=>{
    const views=saveReconView([],"Mine",{mine:true},"board");
    expect(saveReconView(views,"mine",{qc:true},"list")).toEqual([{name:"mine",query:{qc:true},view:"list"}]);
  });
  it("restores only a valid, recent exact board position",()=>{
    const key=positionKey("/recon-board?page=2");
    const raw=JSON.stringify({key,at:1000,x:50,windowY:25,ancestors:[0,20],collapsed:{FULL:true,UNKNOWN:true}});
    expect(readBoardPosition(raw,key,1001)).toMatchObject({x:50,ancestors:[0,20],collapsed:{FULL:true}});
    expect(readBoardPosition(raw,positionKey("/recon-board?page=1"),1001)).toBeNull();
    expect(readBoardPosition(raw,key,3_601_001)).toBeNull();
    expect(readBoardPosition(raw,key,999)).toBeNull();
    expect(readBoardPosition(raw.replace('"x":50','"x":-1'),key,1001)).toBeNull();
  });
});

describe("Personal Recon list columns",()=>{
  it("restores a validated order without customer data or duplicate columns",()=>{
    expect(readListColumns('["owner","private VIN","stage","owner","customer@example.com"]')).toEqual(["owner","stage"]);
    expect(readListColumns("bad")).toEqual(DEFAULT_RECON_LIST_COLUMNS);
    expect(readListColumns(null)).toEqual(DEFAULT_RECON_LIST_COLUMNS);
    expect(readListColumns("[]")).toEqual([]);
  });
  it("supports moving columns in either direction and safe bounds",()=>{
    expect(moveListColumn(["stage","owner","due"],"owner",-1)).toEqual(["owner","stage","due"]);
    expect(moveListColumn(["stage","owner"],"owner",1)).toEqual(["stage","owner"]);
    expect(moveListColumn(["stage"],"owner",-1)).toEqual(["stage"]);
  });
  it("keeps the advisory queue in reusable saved views",()=>{
    expect(savedViewQuery({queue:"stalled",q:"private"})).toEqual({queue:"stalled"});
    expect(savedViewQuery({queue:"at-risk"})).toEqual({queue:"at-risk"});
  });
});
