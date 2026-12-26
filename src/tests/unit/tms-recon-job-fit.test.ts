import { describe,expect,it } from "vitest";
import { evaluateReconJobFit } from "@/server/tms-recon/capacity";
const worker={userId:"a",name:"A",available:true,qualified:true};
const job={id:"job",repairOrderId:"ro",requiredSkills:["BRAKES"],requiredCertifications:["CERT"],guideMinutes:90};
const qualifiers=[{technicianUserId:"a",type:"SKILL",code:"BRAKES"},{technicianUserId:"a",type:"CERTIFICATION",code:"CERT"}];
const input={workers:[worker],assignments:[],jobs:[job],qualifications:qualifiers,rosterComplete:true,activeOrdersPerWorker:2};
describe("job-specific personnel fit",()=>{
  it("requires exact skill and certification and never fabricates guide time",()=>{
    expect(evaluateReconJobFit(input)).toMatchObject({waitingJobs:1,withVerifiedFit:1,jobs:[{guideMinutes:90,eligibleWorkers:[{userId:"a"}],status:"VERIFIED_PERSONNEL_FIT"}]});
    expect(evaluateReconJobFit({...input,jobs:[{...job,guideMinutes:null}],qualifications:qualifiers.slice(0,1)})).toMatchObject({withVerifiedFit:0,withoutVerifiedFit:1,jobs:[{guideMinutes:null}]});
    expect(evaluateReconJobFit({...input,qualifications:[...qualifiers.slice(0,1),{...qualifiers[1],type:"SKILL"}]})).toMatchObject({withoutVerifiedFit:1});
  });
  it("does not offer unavailable or committed technicians",()=>{
    expect(evaluateReconJobFit({...input,workers:[{...worker,available:false}]})).toMatchObject({withoutVerifiedFit:1});
    expect(evaluateReconJobFit({...input,assignments:[{workerId:"a",repairOrderId:"other",jobId:"current",status:"ACTIVE",customerRepair:true},{workerId:"a",repairOrderId:"other",jobId:"next",status:"STAGED",customerRepair:true}]})).toMatchObject({withoutVerifiedFit:1});
  });
  it("does not infer missing or malformed requirements or incomplete roster as no fit",()=>{
    for(const bad of [null,{},[" "],[]])expect(evaluateReconJobFit({...input,jobs:[{...job,requiredSkills:bad,requiredCertifications:[]}]})).toMatchObject({unverified:1,withoutVerifiedFit:0});
    expect(evaluateReconJobFit({...input,rosterComplete:false,workers:[{...worker,available:null}]})).toMatchObject({unverified:1});
  });
});
