import {describe,expect,it,vi} from "vitest";
import {normalizeCustody,normalizeReceivedPartOutcome} from "@/server/service-close-parts/domain";
import {assertVendorPartsDelivered,deliveredForDemand,vendorDeliveryEvidence,vendorDeliveryReady} from "@/server/service-close-parts/vendor-delivery";

const demand={id:"demand-1",partId:"part-1",quantityRequired:3,status:"OPEN"};
const event=(quantity:number, work="work-1", id="demand-1",partId="part-1",occurredAt=new Date("2026-12-26T10:00:00Z"))=>({quantity,partId,evidence:vendorDeliveryEvidence(work,id,"Vendor employee","delivery-1"),occurredAt});
const base={idempotencyKey:"request-1",repairOrderId:"ro-1",receiptId:"receipt-1",lineIndex:0,quantity:2,occurredAt:"2026-12-26T10:00:00Z",outcome:"VENDOR_DELIVERY",vendorWorkId:"work-1",receiver:"Vendor employee",deliveryReference:"signed delivery slip"};
describe("receipt-linked vendor deliveries",()=>{
  it("requires actual receiver and a reference, and rejects generic free-text shipment",()=>{
    expect(normalizeReceivedPartOutcome(base)).toMatchObject({outcome:"VENDOR_DELIVERY",quantity:2,receiver:"Vendor employee",deliveryReference:"signed delivery slip"});
    expect(()=>normalizeReceivedPartOutcome({...base,receiver:""})).toThrow("Vendor receiver");
    expect(()=>normalizeReceivedPartOutcome({...base,quantity:0})).toThrow();
    expect(()=>normalizeReceivedPartOutcome({...base,deliveryReference:""})).toThrow();
    expect(()=>normalizeCustody({...base,partId:"part-1",type:"VENDOR_SHIP",sourceId:"note",stockLocationId:"stock",reason:"delivery",evidence:["note"]})).toThrow();
  });
  it("counts only the same part and demand, requires exact total and rejects cancelled delivery history",()=>{
    expect(deliveredForDemand([event(1),event(3,"work-1","different"),event(5,"work-1","demand-1","other")],demand)).toBe(1);
    expect(vendorDeliveryReady([demand],[event(1)])).toBe(false);
    expect(vendorDeliveryReady([demand],[event(1),event(2)])).toBe(true);
    expect(vendorDeliveryReady([demand],[event(4)])).toBe(false);
    expect(vendorDeliveryReady([],[event(3)])).toBe(false);
    expect(vendorDeliveryReady([demand,{id:"cancelled",partId:"part-1",quantityRequired:1,status:"CANCELLED"}],[event(3),event(1,"work-1","cancelled")])).toBe(false);
  });
  it("enforces current trip, legacy reconciliation and release-time evidence",async()=>{
    const tx={partReceivingDiscrepancy:{count:vi.fn().mockResolvedValue(0)},repairVendorWork:{count:vi.fn().mockResolvedValue(1)},repairPartDemand:{findMany:vi.fn().mockResolvedValue([demand])},partCustodyEvent:{count:vi.fn().mockResolvedValue(0),findMany:vi.fn().mockImplementation(async (args)=>args.where.sourceType==="PART_CUSTODY"?[]:[event(3)])},enterpriseCommandLedger:{findMany:vi.fn().mockResolvedValue([])}};
    const input={organizationId:"org",repairOrderId:"ro-1",workId:"work-1",occurredAt:new Date("2026-12-27T10:00:00Z")};
    await expect(assertVendorPartsDelivered(tx as never,input)).resolves.toBeUndefined();
    expect(tx.partCustodyEvent.findMany.mock.calls[0][0]).toMatchObject({where:{organizationId:"org",type:"VENDOR_SHIP",sourceType:"PART_RECEIPT_LINE",evidence:{array_contains:["VENDOR_WORK_DELIVERY:work-1"]}}});
    await expect(assertVendorPartsDelivered(tx as never,{...input,occurredAt:new Date("2026-12-25T10:00:00Z")})).rejects.toThrow("full receipt-linked");
    tx.partCustodyEvent.findMany.mockImplementationOnce(async()=>[event(3)]).mockImplementationOnce(async()=>[{id:"legacy",partId:"part-1",quantity:1}]);
    await expect(assertVendorPartsDelivered(tx as never,input)).rejects.toThrow("Historical");
    tx.partReceivingDiscrepancy.count.mockResolvedValueOnce(1);
    await expect(assertVendorPartsDelivered(tx as never,input)).rejects.toThrow("direct vendor receipt exception");
    tx.repairVendorWork.count.mockResolvedValueOnce(2);
    await expect(assertVendorPartsDelivered(tx as never,input)).rejects.toThrow("full receipt-linked");
  });
});
