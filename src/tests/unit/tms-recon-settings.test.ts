import {describe,expect,it} from "vitest";
import {DEFAULT_RECON_SETTINGS,normalizeReconSettings} from "@/server/tms-recon/settings";
describe("TMS Recon operational settings",()=>{
  it("uses the documented defaults and allows a valid store-specific config",()=>{expect(normalizeReconSettings({})).toEqual(DEFAULT_RECON_SETTINGS);expect(normalizeReconSettings({rapidCapCents:125000,targetsBusinessMinutes:{"RAPID:REPAIR":480},holidays:["2026-12-25","2026-12-25"]})).toMatchObject({rapidCapCents:125000,targetsBusinessMinutes:{"RAPID:REPAIR":480},holidays:["2026-12-25"]});});
  it("does not allow unrelated or external delivery configuration",()=>{expect(()=>normalizeReconSettings({COLLECTIONS_MODULE:"LIVE"})).toThrow();expect(()=>normalizeReconSettings({sms:"LIVE"})).toThrow();});
  it("rejects invalid values and reversed thresholds",()=>{for(const x of [{rapidCapCents:-1},{customerCapacityPercent:101},{approvalEscalationMinutes:[480,240]},{amberPercent:150,redPercent:100},{targetsBusinessMinutes:{"OTHER:REPAIR":480}},{holidays:["2026-02-30"]}])expect(()=>normalizeReconSettings(x)).toThrow();});
  it("validates overnight windows and rejects overlapping intervals",()=>{const businessWindows=[{weekday:1,opensAtMinute:1320,closesAtMinute:120},{weekday:2,opensAtMinute:180,closesAtMinute:600}]; expect(normalizeReconSettings({businessWindows}).businessWindows).toEqual(businessWindows);expect(()=>normalizeReconSettings({businessWindows:[...businessWindows,{weekday:2,opensAtMinute:60,closesAtMinute:180}]})).toThrow(/overlap/);});
});
