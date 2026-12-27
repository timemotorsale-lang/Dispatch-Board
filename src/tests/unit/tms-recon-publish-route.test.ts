import { describe, expect, it, vi } from "vitest";
const {publish,auth}=vi.hoisted(()=>({publish:vi.fn(),auth:vi.fn()}));
vi.mock("@/server/auth/current-user",()=>({getCurrentUser:auth}));
vi.mock("@/server/tms-recon/communications/service",()=>({publishReconCommunication:publish}));
import {POST} from "@/app/api/recon-communications/publish/route";

const url="https://dispatch.example.invalid/api/recon-communications/publish",origin="https://dispatch.example.invalid";
const request=(body:string,headers:Record<string,string>={})=>new Request(url,{method:"POST",headers:{"content-type":"application/json",origin,"sec-fetch-site":"same-origin",...headers},body});
describe("Authenticated Recon publish route",()=>{
  it("rejects foreign, missing, opaque and cross-site origins before authentication or publishing",async()=>{
    for(const headers of [{origin:"https://untrusted.example.invalid"},{origin:""},{origin:"null"},{"sec-fetch-site":"cross-site"}]){
      expect((await POST(request("{}",headers))).status).toBe(403);
    }
    expect(publish).not.toHaveBeenCalled();expect(auth).not.toHaveBeenCalled();
  });
  it("rejects oversized and non-JSON envelopes without processing the secret",async()=>{
    expect((await POST(request("x".repeat(4097)))).status).toBe(413);
    expect((await POST(request("{}",{"content-type":"text/plain"}))).status).toBe(400);
    expect((await POST(request("invalid"))).status).toBe(400);
    expect(publish).not.toHaveBeenCalled();
  });
  it("passes an authenticated envelope and transport, suppresses unknown errors",async()=>{
    const actor={id:"synthetic"};auth.mockResolvedValue(actor);
    publish.mockResolvedValueOnce({duplicate:false,record:{state:"SENT"}});
    const body={repairOrderId:"r1",kind:"READY_FOR_PICKUP",eventId:"e1",channel:"EMAIL"};
    const result=await POST(request(JSON.stringify(body)));expect(result.status).toBe(201);expect(result.headers.get("cache-control")).toBe("no-store");
    expect(publish).toHaveBeenCalledWith(actor,body,{transport:expect.any(Function)});
    publish.mockRejectedValueOnce(new Error("synthetic secret that must not be disclosed"));
    const failure=await POST(request(JSON.stringify(body)));expect(failure.status).toBe(400);expect(await failure.text()).not.toContain("synthetic secret");
  });
});
