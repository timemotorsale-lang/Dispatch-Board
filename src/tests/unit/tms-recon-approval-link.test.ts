import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { hashAccessToken } from "@/server/customer-lifecycle/domain";
import { prepareReconEstimateApprovalUrl } from "@/server/tms-recon/communications/approval-link";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_MINNEAPOLIS_LOCATION as location } from "@/server/appointments/location-foundation";
import { reconRecipientConfirmation } from "@/server/tms-recon/communications/domain";
import type { SyntheticReconProvider } from "@/server/tms-recon/communications/service";

const origin = "https://example.invalid";
const token = () => randomBytes(32).toString("base64url");

describe("Recon ephemeral approval URL", () => {
  it("accepts only the original canonical bearer, never a persisted hash", () => {
    const raw = token(), hash = hashAccessToken(raw);
    expect(prepareReconEstimateApprovalUrl(raw, hash, origin)).toBe(`${origin}/portal/estimate/${raw}`);
    for (const wrong of [undefined, hash, token(), `/${raw}`, `${raw}?`, `${raw}=`, { raw }]) expect(prepareReconEstimateApprovalUrl(wrong, hash, origin)).toBeNull();
    expect(prepareReconEstimateApprovalUrl(raw, "0".repeat(64), origin)).toBeNull();
    expect(prepareReconEstimateApprovalUrl(raw, "not-a-digest", origin)).toBeNull();
  });
  it("only accepts a configured HTTPS origin, never a path, credentials, redirect or query", () => {
    const raw = token(), hash = hashAccessToken(raw);
    expect(prepareReconEstimateApprovalUrl(raw, hash, `${origin}/`)).toBe(`${origin}/portal/estimate/${raw}`);
    for (const wrong of [undefined, "http://example.invalid", "https://example.invalid/portal", "https://example.invalid/?redirect=attacker", "https://example.invalid/#", "https://user:password@example.invalid", "https://example.invalid/.", "https://example.invalid\\", "https://example.invalid/?", "//example.invalid", "https://example.invalid@attacker.invalid", "https://example.invalid\n.attacker.invalid"]) expect(prepareReconEstimateApprovalUrl(raw, hash, wrong)).toBeNull();
  });
});

describe.skipIf(process.env.TMS_RECON_COMMUNICATIONS_ISOLATED_TEST !== "YES")("Recon approval-link simulation on disposable local database", () => {
  it("uses the one-time canonical creation token, rechecks it at retry, and never records delivery or sends", async () => {
    const db = new URL(process.env.DATABASE_URL ?? "invalid:");
    if (db.hostname !== "127.0.0.1" || db.port !== "55617" || db.pathname !== "/tms_recon_test" || !db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_")) throw new Error("Synthetic local test schema required.");
    const { prisma } = await import("@/server/db/client");
    const { executeCustomerLifecycleCommand } = await import("@/server/customer-lifecycle/service");
    const { queueReconCommunication, dispatchSyntheticReconCommunication } = await import("@/server/tms-recon/communications/service");
    vi.stubEnv("TMS_RECON_BOARD", "LIVE");
    const env = { TMS_RECON_BOARD: "LIVE", TMS_RECON_EMAIL_SENDING: "DRY_RUN", TMS_RECON_CONTACT_HASH_KEY: "synthetic-recon-approval-link-fingerprint-only", TMS_RECON_PUBLIC_WEBHOOK_BASE_URL: origin };
    const now = new Date("2030-01-07T16:00:00Z"), later = new Date(+now + 61_000), before = new Date("2025-01-06T16:00:00Z"), expiry = new Date("2030-01-08T16:00:00Z");
    try {
      const gm = await prisma.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" } });
      const actor: AuthenticatedUser = { id: gm.id, name: gm.name, email: gm.email, isActive: true, roles: ["General Manager"], duties: { direct: [], roleDefaults: [], all: [] } };
      const site = { organizationId: location.organizationId, locationId: location.id }, tag = `SYNTHETIC-LINK-${randomUUID().slice(0,8)}`, email = `${tag.toLowerCase()}@example.invalid`;
      const customer = await prisma.customer.create({ data: { organizationId: site.organizationId, customerNumber: tag, displayName: "Synthetic approval customer", email } });
      await prisma.customerContactPoint.create({ data: { customerId: customer.id, type: "EMAIL", value: email, normalizedValue: email, consentStatus: "UNKNOWN", isPrimary: true, updatedAt: new Date("2024-12-31T16:00:00Z") } });
      await prisma.customerCommunicationPreference.create({ data: { organizationId: site.organizationId, customerId: customer.id, channel: "EMAIL", purpose: "ESTIMATE_APPROVAL", status: "GRANTED", source: "SYNTHETIC", timezone: "America/Chicago", effectiveFrom: before, recordedByUserId: actor.id, reason: "Synthetic approval simulation consent" } });
      const vehicle = await prisma.vehicle.create({ data: { organizationId: site.organizationId, vehicleNumber: tag, make: "Toyota", model: "Camry", year: 2020, vinState: "NON_VIN_EXCEPTION", nonVinReason: "Synthetic only", vinValidationSource: "SYNTHETIC" } });
      const intake = { ...site, customerId: customer.id, vehicleId: vehicle.id, origin: "CUSTOMER_REPAIR", intakeSource: "WALK_IN" } as const;
      const visit = await prisma.serviceVisit.create({ data: { ...intake, arrivedAt: before, concernSummary: "Synthetic test", consentStatus: "NOT_REQUIRED", transportMode: "DROP_OFF", createdByUserId: actor.id } });
      const order = await prisma.repairOrder.create({ data: { ...intake, serviceVisitId: visit.id, repairOrderNumber: tag, openedAt: before, stageStartedAt: before, ownerUserId: actor.id, targetAt: expiry, nextAction: "Synthetic estimate", stage: "AUTHORIZATION" } });
      const estimate = await prisma.repairEstimateVersion.create({ data: { organizationId: site.organizationId, repairOrderId: order.id, version: 1, lineItems: [{ key: "labor", type: "LABOR", quantity: 1, unitPriceCents: 1000, description: "Synthetic" }], laborSubtotalCents: 1000, partsSubtotalCents: 0, feeSubtotalCents: 0, discountCents: 0, taxCents: 0, totalCents: 1000, taxBoundary: "Synthetic", expiresAt: expiry, presentedAt: before, presentationChannel: "INTERNAL", authorUserId: actor.id } });
      await prisma.serviceDocument.create({ data: { organizationId: site.organizationId, repairOrderId: order.id, kind: "ESTIMATE", sourceId: estimate.id, sourceVersion: 1, templateVersion: "synthetic", content: { synthetic: true }, sha256: hashAccessToken(tag), createdByUserId: actor.id } });
      async function createRequest(simulate=true) {
        const action = { action: "CREATE_ESTIMATE_APPROVAL", repairOrderId: order.id, estimateVersionId: estimate.id, channel: "EMAIL", destination: email, expiresAt: expiry.toISOString(), idempotencyKey: randomUUID(), reason: "Synthetic link simulation" };
        // The disposable DB has customer-lifecycle rollout OFF. Use the canonical service fixture dependency, never modify any feature flag; real Recon claim checks remain enabled.
        const result = await executeCustomerLifecycleCommand(actor, action, {enforceRollout:false});
        if (!("accessToken" in result) || typeof result.accessToken !== "string") throw new Error("Original canonical token unavailable.");
        const replay = await executeCustomerLifecycleCommand(actor, action, {enforceRollout:false});
        expect("accessToken" in replay).toBe(false);
        const raw = result.accessToken;
        const approval = await prisma.customerEstimateApprovalRequest.findUniqueOrThrow({ where: { tokenHashSha256: hashAccessToken(raw) } });
        if(!simulate)return {raw,approval,id:""};
        const saved = await queueReconCommunication(actor, { repairOrderId: order.id, eventId: approval.id, kind: "ESTIMATE_APPROVAL", channel: "EMAIL" }, { env, now });
        expect(saved.record.state, saved.record.stateReason).toBe("DRY_RUN");
        return { raw, approval, id: saved.record.id };
      }
      const send = vi.fn(async(request: Parameters<SyntheticReconProvider>[0]) => {
        expect(Object.keys(request).sort()).toEqual(["attempt", "channel", "eventKind", "idempotencyKey"]);
        expect(request.eventKind).toBe("ESTIMATE_APPROVAL");
        return request.attempt === 1 ? "TEMPORARY" as const : "ACCEPTED" as const;
      });
      const first = await createRequest();
      for (const proof of [undefined, first.approval.tokenHashSha256, token()]) await expect(dispatchSyntheticReconCommunication(actor, first.id, send, {env, now, approvalToken: proof})).rejects.toThrow("unavailable");
      await expect(dispatchSyntheticReconCommunication(actor, first.id, send, {env: {...env,TMS_RECON_PUBLIC_WEBHOOK_BASE_URL:"https://example.invalid/customer-app"}, now, approvalToken:first.raw})).rejects.toThrow("unavailable");
      expect(await prisma.tmsReconCommunication.findUnique({where:{id:first.id}})).toMatchObject({state:"DRY_RUN", attempts:0, providerMessageId:null, deliveredAt:null});
      expect(send).not.toHaveBeenCalled();
      expect(await dispatchSyntheticReconCommunication(actor, first.id, send, {env, now, approvalToken:first.raw})).toEqual({state:"SIMULATION_RETRY_PENDING",attempted:true});
      await expect(dispatchSyntheticReconCommunication(actor, first.id, send, {env, now:later, approvalToken:token()})).rejects.toThrow("unavailable");
      expect(await dispatchSyntheticReconCommunication(actor, first.id, send, {env, now:later, approvalToken:first.raw})).toEqual({state:"SIMULATION_ACCEPTED",attempted:true});
      expect(await dispatchSyntheticReconCommunication(actor, first.id, send, {env, now:later})).toEqual({state:"SIMULATION_ACCEPTED",attempted:false});
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[0][0].idempotencyKey).toBe(send.mock.calls[1][0].idempotencyKey);
      expect(JSON.stringify(send.mock.calls).includes(first.raw)).toBe(false);
      expect(JSON.stringify(send.mock.calls).includes(email)).toBe(false);
      const stale = await createRequest(), current = await createRequest();
      // A fresh request makes the older event ineligible, even with its real token.
      expect(await dispatchSyntheticReconCommunication(actor, stale.id, send, {env, now, approvalToken:stale.raw})).toEqual({state:"SIMULATION_BLOCKED",attempted:false});
      const grant = await prisma.vehiclePortalGrant.findUniqueOrThrow({where:{tokenHashSha256:hashAccessToken(current.raw)}});
      await executeCustomerLifecycleCommand(actor, {action:"REVOKE_PORTAL_GRANT",subjectId:grant.id,idempotencyKey:randomUUID(),reason:"Synthetic revocation before send"}, {enforceRollout:false});
      expect(await dispatchSyntheticReconCommunication(actor, current.id, send, {env, now, approvalToken:current.raw})).toEqual({state:"SIMULATION_BLOCKED",attempted:false});
      expect(send).toHaveBeenCalledTimes(2);
      const rows = await prisma.tmsReconCommunication.findMany({where:{repairOrderId:order.id}});
      expect(rows.every(row=>row.mode==="DRY_RUN"&&row.deliveredAt===null&&row.providerMessageId===null)).toBe(true);
      expect(JSON.stringify(rows).includes(first.raw)).toBe(false);
      expect(JSON.stringify(rows).includes(`${origin}/portal/estimate/`)).toBe(false);
      expect(await prisma.customerEstimateApprovalRequest.findUnique({where:{id:first.approval.id}})).toMatchObject({status:"PENDING",deliveredAt:null});
      expect(await prisma.outboundMessage.count({where:{organizationId:site.organizationId,to:email}})).toBe(0);
      expect(await prisma.repairOrder.findUnique({where:{id:order.id}})).toEqual(order);
      const {publishReconCommunication,recordReconEmailStatus}=await import("@/server/tms-recon/communications/service");
      const liveEnv={...env,TMS_RECON_BOARD:"LIVE",TMS_RECON_EMAIL_SENDING:"LIVE",TMS_RECON_EMAIL_CALLBACKS:"LIVE",TMS_RECON_EMAIL_ROUTING_VERIFIED:"YES",TMS_RECON_EMAIL_ORGANIZATION_ID:site.organizationId,TMS_RECON_EMAIL_LOCATION_ID:site.locationId,TMS_RECON_EMAIL_FROM:"recon@example.invalid",TMS_RECON_EMAIL_WEBHOOK_SECRET:`whsec_${Buffer.alloc(32,7).toString("base64")}`,TMS_RECON_EMAIL_API_KEY:"re_synthetic_only",TMS_RECON_EMAIL_PUBLISH_MODE:"CANARY",TMS_RECON_EMAIL_CANARY_RECIPIENT:email};
      const live=await createRequest(false);
      const input={repairOrderId:order.id,eventId:live.approval.id,kind:"ESTIMATE_APPROVAL",channel:"EMAIL",approvalToken:live.raw,recipientProof:reconRecipientConfirmation({...site,repairOrderId:order.id,customerId:customer.id},"EMAIL",email,liveEnv.TMS_RECON_CONTACT_HASH_KEY)};
      const providerId=randomUUID();
      const binding=(await import("@/server/tms-recon/communications/email-webhook")).reconEmailBinding(liveEnv)!;
      const transport=vi.fn(async (_url:string,init:RequestInit)=>{
        // The durable claim MUST exist before transport sees the request.
        const claimed=await prisma.tmsReconCommunication.findFirstOrThrow({where:{eventId:live.approval.id}});
        expect(claimed.state).toBe("LIVE_IN_FLIGHT");
        const body=JSON.parse(String(init.body));expect(body.to).toEqual([email]);expect(body.text).toContain(`${origin}/portal/estimate/${live.raw}`);
        if(claimed.attempts===1)return new Response("{}",{status:429});
        await expect(recordReconEmailStatus(binding,{providerMessageId:providerId,recipient:email,status:"delivered"})).rejects.toThrow("before claim finalization");
        return new Response(JSON.stringify({id:providerId}),{status:200});
      });
      await expect(publishReconCommunication(null,input,{env:liveEnv,now,transport})).rejects.toThrow("Authentication required");
      await expect(publishReconCommunication(actor,input,{env:{...liveEnv,TMS_RECON_EMAIL_PUBLISH_MODE:"OFF"},now,transport})).rejects.toThrow("Live Recon delivery requires");
      await expect(publishReconCommunication(actor,input,{env:{...liveEnv,TMS_RECON_EMAIL_CANARY_RECIPIENT:"wrong@example.invalid"},now,transport})).rejects.toThrow("Live Recon delivery requires");
      await expect(publishReconCommunication(actor,{...input,recipientProof:"0".repeat(64)},{env:liveEnv,now,transport})).rejects.toThrow("exact reviewed recipient");
      await expect(publishReconCommunication(actor,{...input,approvalToken:token()},{env:liveEnv,now,transport})).rejects.toThrow("original current approval token");
      await expect(publishReconCommunication(actor,{...input,eventId:first.approval.id,approvalToken:first.raw},{env:liveEnv,now,transport})).rejects.toThrow("simulation history");
      expect(transport).not.toHaveBeenCalled();
      const attempt=await publishReconCommunication(actor,input,{env:liveEnv,now,transport});expect(attempt.record.state).toBe("RETRY_PENDING");
      expect((await publishReconCommunication(actor,input,{env:liveEnv,now,transport})).duplicate).toBe(true);
      expect(transport).toHaveBeenCalledTimes(1);
      expect((await publishReconCommunication(actor,input,{env:liveEnv,now:later,transport})).record.state).toBe("SENT");
      expect(transport).toHaveBeenCalledTimes(2);
      expect(new Headers(transport.mock.calls[0][1].headers).get("Idempotency-Key")).toBe(new Headers(transport.mock.calls[1][1].headers).get("Idempotency-Key"));
      expect((await publishReconCommunication(actor,input,{env:liveEnv,now:later,transport})).duplicate).toBe(true);
      const liveRecord=await prisma.tmsReconCommunication.findUniqueOrThrow({where:{id:attempt.record.id}});
      expect(liveRecord).toMatchObject({mode:"LIVE",state:"SENT",attempts:2,deliveredAt:null});
      expect(JSON.stringify(liveRecord)).not.toContain(live.raw);expect(JSON.stringify(liveRecord)).not.toContain(email);
      await recordReconEmailStatus(binding,{providerMessageId:liveRecord.providerMessageId!,recipient:email,status:"delivered"});
      expect(await prisma.tmsReconCommunication.findUnique({where:{id:liveRecord.id}})).toMatchObject({state:"DELIVERED"});
      // Provider evidence does not silently bypass the canonical approval decision or delivery command.
      expect(await prisma.customerEstimateApprovalRequest.findUnique({where:{id:live.approval.id}})).toMatchObject({status:"PENDING",deliveredAt:null});
      const uncertain=await createRequest(false),uncertainInput={...input,eventId:uncertain.approval.id,approvalToken:uncertain.raw};
      const fail=vi.fn(async()=>{throw new Error("fixture ambiguous outcome");});
      expect((await publishReconCommunication(actor,uncertainInput,{env:liveEnv,now,transport:fail})).record.state).toBe("UNCERTAIN");
      expect((await publishReconCommunication(actor,uncertainInput,{env:liveEnv,now:later,transport:fail})).duplicate).toBe(true);expect(fail).toHaveBeenCalledTimes(1);
      const concurrent=await createRequest(false),concurrentInput={...input,eventId:concurrent.approval.id,approvalToken:concurrent.raw};
      let entered!:()=>void,finish!:()=>void;
      const firstEntered=new Promise<void>(resolve=>{entered=resolve;});
      const finishCall=new Promise<void>(resolve=>{finish=resolve;});
      const pending=vi.fn(async()=>{entered();await finishCall;return new Response(JSON.stringify({id:randomUUID()}),{status:200});});
      const sending=publishReconCommunication(actor,concurrentInput,{env:liveEnv,now,transport:pending});
      await Promise.race([firstEntered,sending.then(()=>{throw new Error("Transport never started.");})]);
      try{
        const duplicate=await publishReconCommunication(actor,concurrentInput,{env:liveEnv,now:later,transport:pending});
        expect(duplicate).toMatchObject({duplicate:true,record:{state:"LIVE_IN_FLIGHT"}});
        const recovery=await publishReconCommunication(actor,concurrentInput,{env:liveEnv,now:new Date(+now+301_000),transport:pending});
        expect(recovery).toMatchObject({duplicate:true,record:{state:"UNCERTAIN"}});
      }finally{finish();}
      expect((await sending).record.state).toBe("UNCERTAIN");expect(pending).toHaveBeenCalledTimes(1);
      expect(await prisma.outboundMessage.count({where:{organizationId:site.organizationId,to:email}})).toBe(0);
      expect(await prisma.repairOrder.findUnique({where:{id:order.id}})).toEqual(order);
    } finally { vi.unstubAllEnvs(); }
  },60_000);
});
