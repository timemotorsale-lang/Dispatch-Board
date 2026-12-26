import {describe,it,expect} from "vitest";
import {runComplexReconScenario} from "@/tests/helpers/tms-recon-complex-scenario";

describe.skipIf(process.env.TMS_RECON_EXCEPTION_ISOLATED_TEST!=="YES")("TMS Recon canonical complex customer exception journey (disposable DB)",()=>{
  it("contains partial approval, scoped parts procurement and return, active revision, sublet and QC rework on one order",async()=>{
    await runComplexReconScenario(expect,{schema:"dispatch_board_e2e_tms_recon_m3fresh"});
  },90000);
});
