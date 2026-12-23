import { describe, it, expect } from "vitest";
import { agingBand, detailedAgingBand, agingSummary, agingMovement, installmentPerformance, performanceRange, receiptPerformance, receiptWindows, targetPeriod } from "@/features/collections/domain/performance";

describe("collections performance calculations", () => {
  const today = "2026-12-22";
  it("uses exhaustive reporting boundaries independent of the operational grace period",()=>{
    expect([0,1,15,16,30,31,60,61,90,91,120,121,180,181].map(agingBand)).toEqual(["current","1-15","1-15","16-30","16-30","31-60","31-60","61-90","61-90","91-120","91-120","121-180","121-180","181+"]);
    expect(agingBand(-1)).toBe("unknown");
    expect([0,1,7,8,15,16,30,31,45,46,60,61,90,91,120,121,180,181,-1].map(detailedAgingBand)).toEqual(["current","1-7","1-7","8-15","8-15","16-30","16-30","31-45","31-45","46-60","46-60","61-90","61-90","91-120","91-120","121-180","121-180","181+","unknown"]);
    const row=(accountId:string,daysPastDue:number)=>({accountId,daysPastDue,totalBalanceCents:10000,amountDueCents:1000});
    const first=[row("a",0),row("b",31),row("c",91),row("missing",60)],last=[row("a",31),row("b",0),row("c",130),row("new",0)];
    expect(agingSummary(first)).toMatchObject({count:4,balanceCents:40000,delinquentCount:3,over30:3,over60:1,over90:1,delinquencyRate:75,delinquentBalanceRate:75});
    expect(agingSummary(first).detailedBands.reduce((n,b)=>n+b.count,0)).toBe(first.length);
    expect(agingMovement(first,last)).toMatchObject({comparable:3,delinquent:2,cured:1,rate:50,rolled:2,improved:1,newlyLate:1,newDelinquencyRate:100});
    expect(agingMovement(first,[]).rate).toBeNull();
  });
  it("uses business-day ranges and rejects future, invalid and overly broad periods", () => {
    expect(performanceRange({ period: "previous-month" }, today)).toEqual({ period: "previous-month", from: "2026-11-01", to: "2026-11-30" });
    expect(performanceRange({ period: "week" }, today).from).toBe("2026-12-21");
    expect(performanceRange({ period: "year" }, today).from).toBe("2026-01-01");
    for (const raw of [{ period:"custom",from:"2025-01-01",to:today },{period:"custom",from:today,to:"2026-12-23"},{period:"custom",from:"2026-02-30",to:today},{period:"unknown"}]) expect(()=>performanceRange(raw,today)).toThrow();
    expect(performanceRange({period:"365"},today).from).toBe("2025-12-23");
    expect(performanceRange({period:"180"},today).from).toBe("2026-06-26");
    expect(()=>performanceRange({period:"lifetime"},today)).toThrow();
    const windows = receiptWindows(performanceRange({period:"30"},today));
    expect(windows).toHaveLength(5);
    expect(targetPeriod(performanceRange({period:"month"},today))?.to).toBe("2026-12-31");
    expect(targetPeriod(performanceRange({period:"month"},"2026-12-23"))?.to).toBe("2026-12-31");
    expect(windows.at(-1)?.to).toBe(today);
  });
  it("counts all due installments, including partial and unpaid, not future installments", () => {
    const range = performanceRange({period:"month"},today);
    const rows = [
      {number:1,dueDate:"2026-12-01",amountCents:10000,paidCents:10000,paidOn:"2026-11-30"},
      {number:2,dueDate:"2026-12-05",amountCents:10000,paidCents:10000,paidOn:"2026-12-08"},
      {number:3,dueDate:"2026-12-10",amountCents:10000,paidCents:5000,paidOn:null},
      {number:4,dueDate:"2026-12-22",amountCents:10000,paidCents:0,paidOn:null},
      {number:5,dueDate:"2026-12-23",amountCents:10000,paidCents:0,paidOn:null}
    ];
    expect(installmentPerformance(rows,range)).toMatchObject({due:4,onTime:1,late:1,unpaid:2,partial:1,early:1,onTimePercent:25,satisfactionPercent:62.5,averageDaysLate:3,overdueUnpaid:1,dueTodayUnpaid:1,longestDaysLate:12,consecutiveOnTime:0,distribution:{current:1,"1-15":1,"16-30":0}});
    const result=installmentPerformance(rows,range);
    expect(result.detailedDistribution).toMatchObject({current:1,"1-7":1,"8-15":0});
    expect(result.installments.map(r=>[r.number,r.band,r.daysLate,r.status])).toEqual([[1,"current",0,"on-time"],[2,"1-7",3,"late"],[3,"unpaid",12,"unpaid"],[4,"unpaid",0,"unpaid"]]);
    expect(installmentPerformance([],range).onTimePercent).toBeNull();
  });
  it("does not add applications to gross receipts or credit unverifiable claims", () => {
    const base={accountId:"a",paidDate:today,amountCents:1000,tender:"CASH",receiptStatus:"RECEIVED",applicationStatus:"PENDING",transactionId:null};
    const rows=[{...base,id:"1",applicationStatus:"APPLIED",transactionId:"t1"},{...base,id:"2"},{...base,id:"3",applicationStatus:"REVERSED",transactionId:"t2"},{...base,id:"4",receiptStatus:"REPORTED"},{...base,id:"5",receiptStatus:"VOID"},{...base,id:"6",applicationStatus:"APPLIED",transactionId:"dupe"},{...base,id:"7",applicationStatus:"APPLIED",transactionId:"dupe"}];
    expect(receiptPerformance(rows)).toMatchObject({receivedCount:5,receivedCents:5000,appliedCents:1000,pendingCents:1000,reversedCents:1000,reviewCents:2000,reportedCount:1,voidCount:1});
    expect(receiptPerformance([rows[0],rows[0]]).receivedCents).toBe(0);
  });
});
