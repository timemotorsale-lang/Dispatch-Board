import { describe, expect, it } from "vitest";
import { latestLedgerPayment, latestReceivedPayment, selectLastPayment } from "@/features/collections/domain/last-payment";
import { dateOnly } from "@/features/collections/domain/money-dates";

const today="2026-12-23", old="2026-12-20";
const receipt={id:"receipt",paidDate:old,amountCents:50000,receiptStatus:"RECEIVED",applicationStatus:"PENDING"};
const entry={id:"entry",effectiveDate:dateOnly(old),amountCents:30000,type:"PAYMENT",source:"MANUAL",referenceNumber:"test",idempotencyKey:null};
describe("last documented payment",()=>{
  it("excludes reports, voids, reversed receipts and conflicting evidence",()=>{
    const invalid=[{receiptStatus:"REPORTED"},{receiptStatus:"VOID"},{applicationStatus:"REVERSED"},{applicationStatus:"REVIEW"},{paidDate:"2026-12-24"}].map((override,i)=>({...receipt,id:String(i),paidDate:today,...override}));
    expect(latestReceivedPayment(invalid,today)).toBeNull();
    expect(latestReceivedPayment([...invalid,receipt],today)).toMatchObject({id:"receipt",date:old,label:"Received"});
    expect(latestReceivedPayment([{...receipt,applicationStatus:"APPLIED"}],today)?.label).toBe("Applied");
  });
  it("excludes reversals, opening balances, inferred rows and receipt-linked entries from native selection",()=>{
    const invalid=[{...entry,id:"reversed"},{...entry,id:"opening",type:"OPENING_BALANCE"},{...entry,id:"shadow",idempotencyKey:"shadow:1"},{...entry,id:"linked",idempotencyKey:"receipt:1"},{...entry,id:"future",effectiveDate:dateOnly("2026-12-24")}];
    expect(latestLedgerPayment(invalid,["reversed"],"contract",today)).toBeNull();
    expect(latestLedgerPayment([entry,...invalid],["reversed"],"contract",today)).toMatchObject({id:"entry",amountCents:30000,kind:"ledger"});
    expect(latestLedgerPayment([{...entry,source:"IMPORT"}],[],"contract",today)?.label).toBe("Imported");
  });
  it("prefers receipt evidence on the same date without adding duplicate amounts",()=>{
    const r=latestReceivedPayment([receipt],today),l=latestLedgerPayment([entry],[],"contract",today);
    expect(selectLastPayment(r,l)).toBe(r);
    expect(selectLastPayment(r,{...l!,date:today})?.id).toBe("entry");
    expect(selectLastPayment(null,null)).toBeNull();
  });
});
