import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";

const enabled = process.env.RUN_NEEDED_QUOTE_DB_REGRESSION === "true";
let disconnect: (() => Promise<void>) | undefined;
afterAll(async () => { await disconnect?.(); });

it.runIf(enabled)("audits quote revisions, removes superseded quotes from checkout and safely restores needed parts", async () => {
  const url = new URL(process.env.DATABASE_URL ?? "invalid:");
  if (!["postgres:", "postgresql:"].includes(url.protocol)
    || url.hostname !== "127.0.0.1" || !(url.port === "55439" || (url.port === "55617" && url.pathname === "/tms_recon_test"))
    || !/^dispatch_board_e2e_compact_parts_[a-z0-9_]+$/.test(url.searchParams.get("schema") ?? "")) {
    throw new Error("Use a disposable compact-parts test schema on a local test database.");
  }
  const { prisma } = await import("@/server/db/client");
  disconnect = () => prisma.$disconnect();
  const { correctRepairPartNeed } = await import("@/server/repair-parts-quotes/need-corrections");
  const { saveRepairPartsQuote, correctRepairPartsQuote, checkoutRepairPartsQuote, getRepairPartsQuotes } = await import("@/server/repair-parts-quotes/service");
  const tag = `need-quote-${randomUUID()}`;
  const { id: organizationId } = await prisma.organization.findUniqueOrThrow({ where: { code: "TIME_MOTOR_SALES" } });
  const { id: locationId } = await prisma.location.findUniqueOrThrow({ where: { organizationId_code: { organizationId, code: "TMS-MSP-01" } } });
  const manager = await prisma.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" } });
  const actor = { ...manager, roles: ["General Manager"], duties: { all: [], direct: [], roleDefaults: [] } };
  const customer = await prisma.customer.create({ data: { organizationId, customerNumber: tag, displayName: "Synthetic needed quote test" } });
  const vehicle = await prisma.vehicle.create({ data: { organizationId, vehicleNumber: tag, vinState: "NON_VIN_EXCEPTION", nonVinReason: "Disposable regression", vinValidationSource: "SYNTHETIC_TEST" } });
  const now = new Date();
  const visit = await prisma.serviceVisit.create({ data: { organizationId, locationId, vehicleId: vehicle.id, customerId: customer.id, origin: "CUSTOMER_REPAIR", intakeSource: "WALK_IN", arrivedAt: now, concernSummary: "Synthetic needed quote regression", consentStatus: "NOT_REQUIRED", transportMode: "DROP_OFF", createdByUserId: manager.id } });
  const order = await prisma.repairOrder.create({ data: { organizationId, locationId, vehicleId: vehicle.id, customerId: customer.id, serviceVisitId: visit.id, repairOrderNumber: tag, origin: "CUSTOMER_REPAIR", intakeSource: "WALK_IN", openedAt: now, stageStartedAt: now, targetAt: now, ownerUserId: manager.id, nextAction: "Synthetic needed quote regression" } });
  const part = await prisma.part.create({ data: { organizationId, partNumber: tag, description: "Synthetic bumper", standardCostCents: 100 } });
  const demand = await prisma.repairPartDemand.create({ data: { organizationId, partId: part.id, quantityRequired: 2, repairOrderId: order.id, requiredAt: now, createdByUserId: manager.id } });
  const original = { id:randomUUID(), demandId:demand.id, part:part.description, partNumber:"6612L1630", supplier:"Synthetic supplier", quantity:"2", price:"30.00" };
  const revision = { ...original, id:randomUUID(), partNumber:"86612L1630", price:"29.00" };
  const revise = { mode:"revise", reason:"Missing digit and price correction", idempotencyKey:`${tag}:revise`, quote:revision };
  await saveRepairPartsQuote(actor,order.id,original);
  await expect(correctRepairPartsQuote(null,order.id,original.id,revise)).rejects.toMatchObject({status:401});
  await expect(correctRepairPartNeed(null,order.id,demand.id,{mode:"cancel",expectedDemandVersion:demand.version,reason:"No login",idempotencyKey:`${tag}:unauth`})).rejects.toMatchObject({status:401});
  await expect(correctRepairPartNeed(actor,order.id,demand.id,{ mode:"cancel", expectedDemandVersion:demand.version, reason:"Test", idempotencyKey:`${tag}:blocked-cancel` })).rejects.toThrow(/Withdraw or resolve/);
  await expect(correctRepairPartsQuote(actor,order.id,original.id,revise)).resolves.toMatchObject({ duplicate:false });
  await expect(correctRepairPartsQuote(actor,order.id,original.id,revise)).resolves.toMatchObject({ duplicate:true });
  expect(await prisma.repairPartQuote.findUniqueOrThrow({ where:{id:original.id} })).toMatchObject({ partNumber:original.partNumber, unitPriceCents:3000 });
  const workbook = await getRepairPartsQuotes(actor,order.id);
  expect(workbook.quotes).toEqual(expect.arrayContaining([expect.objectContaining({ id:original.id, state:"Superseded", correction:expect.objectContaining({replacementQuoteId:revision.id}) }), expect.objectContaining({ id:revision.id, state:"Not ordered", supersedesQuoteId:original.id, partNumber:revision.partNumber })]));
  await expect(checkoutRepairPartsQuote(actor,order.id,original.id,"2026-01-01")).rejects.toThrow(/withdrawn or replaced/);
  await expect(correctRepairPartsQuote(actor,order.id,revision.id,{mode:"withdraw",reason:"Incorrect quote request",idempotencyKey:`${tag}:withdraw`})).resolves.toMatchObject({duplicate:false});
  expect(await prisma.partPurchaseOrder.count({ where:{requisition:{demandId:demand.id}} })).toBe(0);
  const change = { mode:"edit",expectedDemandVersion:demand.version,reason:"Correct needed number and quantity",idempotencyKey:`${tag}:edit`, description:"Correct synthetic bumper", partNumber:`${tag}-fixed`, quantityRequired:3, notes:"Confirmed with technician" };
  await expect(correctRepairPartNeed(actor,order.id,demand.id,change)).resolves.toMatchObject({ duplicate:false, result:{quantityRequired:3,status:"OPEN"} });
  await expect(correctRepairPartNeed(actor,order.id,demand.id,change)).resolves.toMatchObject({ duplicate:true });
  await expect(correctRepairPartNeed(actor,order.id,demand.id,{...change,idempotencyKey:`${tag}:stale`})).rejects.toThrow(/changed/);
  expect(await prisma.part.findUniqueOrThrow({where:{id:part.id}})).toMatchObject({partNumber:change.partNumber.toUpperCase(),description:change.description});
  await expect(correctRepairPartNeed(actor,order.id,demand.id,{mode:"cancel",expectedDemandVersion:demand.version+1,reason:"Mistaken cancellation",idempotencyKey:`${tag}:cancel`})).resolves.toMatchObject({result:{status:"CANCELLED"}});
  expect((await getRepairPartsQuotes(actor,order.id)).needs).toEqual(expect.arrayContaining([expect.objectContaining({id:demand.id,status:"CANCELLED",version:demand.version+2})]));
  await expect(correctRepairPartNeed(actor,order.id,demand.id,{mode:"restore",expectedDemandVersion:demand.version+2,reason:"Confirm needed part",idempotencyKey:`${tag}:restore`})).resolves.toMatchObject({result:{status:"OPEN",quantityRequired:3}});
  expect(await prisma.repairPartDemand.count({where:{repairOrderId:order.id}})).toBe(1);
  expect(await prisma.enterpriseAuditEvent.count({where:{organizationId,subjectId:{in:[original.id,revision.id,order.id]},eventType:{in:["REVISE_REPAIR_PART_QUOTE_COMPLETED","WITHDRAW_REPAIR_PART_QUOTE_COMPLETED","CORRECT_REPAIR_PART_DEMAND_COMPLETED","CANCEL_REPAIR_PART_DEMAND_COMPLETED","RESTORE_REPAIR_PART_DEMAND_COMPLETED"]}}})).toBe(5);
}, 60_000);
