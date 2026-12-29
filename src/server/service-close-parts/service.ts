import {normalizeDamageAction} from "./vendor-direct-recovery";
import { createHash, randomUUID } from "node:crypto";
import { hasConstrainedReconGrant } from "@/server/tms-recon/read-service";
import { partsProcurementType, recordedReconBudget } from "@/lib/parts-procurement";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { createEnterpriseCommandRepository, type EnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { describeVehicleOperationsBlock, evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { assertVehicleCapability, isOperationsCoordinatorReceivingUser } from "@/server/enterprise-command/vehicle-capabilities";
import { recordAcquisitionAppraisal } from "@/server/inventory-lifecycle/acquisition";
import { assertAuthenticatedUser, isManager } from "@/server/policies/access";
import {
  normalizeClose,
  normalizeCustody,
  normalizeDiscrepancyResolution,
  normalizeInterchange,
  normalizeInvoiceHandoff,
  normalizeInvoicePackage,
  normalizeOffer,
  normalizeOfferSelection,
  normalizePurchaseOrder,
  normalizePurchasePartCorrection,
  normalizePurchaseRevision,
  normalizePurchaseTransition,
  normalizeReceipt,
  normalizeReceivedPartOutcome,
  normalizeRecovery,
  normalizeRecoveryTransition,
  normalizeReopen,
  normalizeRequisition,
  normalizeTransfer,
  normalizeTransferTransition,
  normalizeVendor,
  object,
  required,
} from "./domain";
import {normalizeVendorLegacyReconciliation,LEGACY_VENDOR_COMMAND,LEGACY_VENDOR_SUBJECT} from "./vendor-legacy-reconciliation";
import { normalizeDirectVendorReceipt, normalizeDirectVendorResolution } from "./vendor-direct-receiving";
import { createServiceClosePartsRepository, type ServiceClosePartsRepository } from "./repository";

type Dependencies = { repairOrderId?: string; enforceRollout?: boolean; foundationRepository?: EnterpriseCommandRepository; now?: () => Date; organizationId?: string; repository?: ServiceClosePartsRepository };
type Domain = "SHOP_OPERATIONS" | "PARTS_OPERATIONS";

function dependencies(input: Dependencies) {
  return { enforceRollout: input.enforceRollout ?? true, foundationRepository: input.foundationRepository ?? createEnterpriseCommandRepository(), now: input.now ?? (() => new Date()), organizationId: input.organizationId ?? INITIAL_ORGANIZATION.id, repository: input.repository ?? createServiceClosePartsRepository() };
}

async function authorize(actor: AuthenticatedUser | null, domain: Domain, manage: boolean, locationId: string | null, context: ReturnType<typeof dependencies>, options: { allowCoordinatorReceiving?: boolean } = {}) {
  const user = assertAuthenticatedUser(actor), capability = domain === "SHOP_OPERATIONS" ? (manage ? "REPAIR_ORDER_MANAGE" : "REPAIR_ORDER_VIEW") : (manage ? "PARTS_MANAGE" : "PARTS_VIEW");
  const grants = await context.foundationRepository.listCapabilityGrants(user.id, context.organizationId);
  try {
    assertVehicleCapability({ actor: user, capability, grants, locationId, now: context.now() });
  } catch (error) {
    if (!options.allowCoordinatorReceiving || domain !== "PARTS_OPERATIONS" || !manage || !isOperationsCoordinatorReceivingUser(user)) throw error;
    assertVehicleCapability({ actor: user, capability: "PARTS_VIEW", grants, locationId, now: context.now() });
  }
  if (manage && context.enforceRollout) {
    const flags = await context.foundationRepository.listFeatureFlags(context.organizationId), decision = evaluateVehicleOperationsFeature(flags, domain, user.id, locationId);
    if (!decision.executable) throw new Error(`${domain === "SHOP_OPERATIONS" ? "Shop" : "Parts"} Operations mutations are not enabled. ${describeVehicleOperationsBlock(decision.reason)}`);
  }
  return user;
}

function command(input: { actorUserId: string; commandType: string; domain: Domain; expectedVersion?: number; idempotencyKey: string; locationId?: string | null; organizationId: string; payload: Record<string, unknown>; reason: string; subjectId: string; subjectType: string }) {
  return normalizeEnterpriseCommand({ ...input, expectedVersion: input.expectedVersion ?? 0, locationId: input.locationId ?? null });
}

function procurementCommandId(organizationId: string, action: string, key: string) {
  const hex = createHash("sha256").update(JSON.stringify(["parts-procurement", organizationId, action, key])).digest("hex");
  const variant = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function payload(value: unknown) {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function integer(value: unknown, label: string) {
  const amount = Number(value);
  if (!Number.isInteger(amount) || amount < 0) throw new Error(`${label} must be a non-negative whole number.`);
  return amount;
}

function snapshot(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function centsFrom(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export async function getServiceClosePartsWorkspace(actor: AuthenticatedUser | null, input: Dependencies = {}) {
  const context = dependencies(input);
  await authorize(actor, "SHOP_OPERATIONS", false, null, context);
  await authorize(actor, "PARTS_OPERATIONS", false, null, context);
  if (input.repairOrderId) {
    const order = await context.repository.repairOrderSite(context.organizationId, input.repairOrderId);
    if (!order) throw new Error("Repair order was not found.");
    await authorize(actor, "SHOP_OPERATIONS", false, order.locationId, context);
    await authorize(actor, "PARTS_OPERATIONS", false, order.locationId, context);
  }
  const [overview, purchaseApprovalRequired] = await Promise.all([
    context.repository.overview(context.organizationId, input.repairOrderId),
    context.repository.purchaseApprovalRequired(context.organizationId),
  ]);
  if (input.repairOrderId && !overview.repairOrders.some(order => order.id === input.repairOrderId)) throw new Error("Repair order was not found.");
  return { ...overview, purchaseApprovalRequired, canSetPurchaseApproval: Boolean(actor && isManager(actor)) };
}

export async function getPartsOperationsSource(actor: AuthenticatedUser | null, input: Dependencies = {}) {
  const context = dependencies(input);
  await authorize(actor, "PARTS_OPERATIONS", false, null, context);
  const overview = await context.repository.overview(context.organizationId);
  return {
    custodyEvents: overview.custodyEvents,
    demands: overview.demands,
    discrepancies: overview.discrepancies,
    locations: overview.locations,
    offers: overview.offers,
    purchaseOrders: overview.purchaseOrders,
    receipts: overview.receipts,
    recoveries: overview.recoveries,
    requisitions: overview.requisitions,
    transfers: overview.transfers,
  };
}

export async function executeServiceClosePartsCommand(actor: AuthenticatedUser | null, value: unknown, input: Dependencies = {}) {
  const raw = object(value), action = required(raw.action, "Action", 80).toUpperCase(), context = dependencies(input);
  if (action === "SET_PURCHASE_APPROVAL_POLICY") {
    const user = await authorize(actor, "PARTS_OPERATIONS", true, null, context);
    if (!isManager(user)) throw new Error("Only a manager can change the purchase approval requirement.");
    if (typeof raw.required !== "boolean") throw new Error("Choose whether purchase approval is required.");
    const subjectType = "PART_PURCHASE_APPROVAL_POLICY";
    const subjectId = `parts-purchase-approval:${context.organizationId}`;
    const version = await context.repository.aggregateVersion(context.organizationId, "PARTS_OPERATIONS", subjectType, subjectId);
    return context.repository.setPurchaseApprovalPolicy(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", expectedVersion: version, idempotencyKey: required(raw.idempotencyKey, "Idempotency key", 200), organizationId: context.organizationId, payload: { required: raw.required }, reason: raw.required ? "Require manager approval for parts purchases." : "Allow parts purchases without manager approval.", subjectId, subjectType }), raw.required);
  }
  if(action===LEGACY_VENDOR_COMMAND){
    const data=normalizeVendorLegacyReconciliation(raw);
    const site=await context.repository.repairOrderSite(context.organizationId,data.repairOrderId);
    if(!site)throw new Error("Repair order was not found.");
    const user=await authorize(actor,"PARTS_OPERATIONS",true,site.locationId,{...context,enforceRollout:true});
    if(!isManager(user))throw new Error("Only a manager can reconcile historical vendor delivery evidence.");
    const grants=await context.foundationRepository.listCapabilityGrants(user.id,context.organizationId);
    for(const capability of ["PARTS_MANAGE","PARTS_VIEW","REPAIR_ORDER_VIEW"] as const){
      if(hasConstrainedReconGrant(grants,capability,site.locationId,context.now()))throw new Error("Unconstrained location capability required.");
      assertVehicleCapability({actor:user,capability,grants,locationId:site.locationId,now:context.now()});
    }
    return context.repository.reconcileLegacyVendorDelivery(command({actorUserId:user.id,commandType:action,domain:"PARTS_OPERATIONS",expectedVersion:0,idempotencyKey:data.idempotencyKey,locationId:site.locationId,organizationId:context.organizationId,payload:payload(data),reason:data.reason,subjectId:data.legacyEventId,subjectType:LEGACY_VENDOR_SUBJECT}),data);
  }
  if(action==="CREATE_DIRECT_VENDOR_REPLACEMENT"||action==="RECORD_DIRECT_VENDOR_CREDIT"){
    if(!isManager(assertAuthenticatedUser(actor)))throw new Error("Manager approval is required for damage follow-up.");
    const data=normalizeDamageAction(raw,action==="RECORD_DIRECT_VENDOR_CREDIT");
    const po=await context.repository.purchaseOrderById(context.organizationId,data.purchaseOrderId);
    if(!po)throw new Error("Purchase order was not found.");
    const user=await authorize(actor,"PARTS_OPERATIONS",true,po.locationId,{...context,enforceRollout:true});
    const grants=await context.foundationRepository.listCapabilityGrants(user.id,context.organizationId);
    for(const capability of ["PARTS_MANAGE","PARTS_VIEW","REPAIR_ORDER_VIEW"] as const){
      if(hasConstrainedReconGrant(grants,capability,po.locationId,context.now()))throw new Error("Unconstrained location capability required.");
      assertVehicleCapability({actor:user,capability,grants,locationId:po.locationId,now:context.now()});
    }
    const prior=await context.repository.commandReceipt(context.organizationId,action,data.idempotencyKey,"PARTS_OPERATIONS");
    const version=prior?.expectedVersion??await context.repository.aggregateVersion(context.organizationId,"PARTS_OPERATIONS","DIRECT_VENDOR_DAMAGE",data.receiptId);
    return context.repository.directVendorDamageAction(command({actorUserId:user.id,commandType:action,domain:"PARTS_OPERATIONS",expectedVersion:version,idempotencyKey:data.idempotencyKey,locationId:po.locationId,organizationId:context.organizationId,payload:payload(data),reason:data.reason,subjectId:data.receiptId,subjectType:"DIRECT_VENDOR_DAMAGE"}),data,procurementCommandId(context.organizationId,action,data.idempotencyKey));
  }
  if (action === "RECEIVE_DIRECT_VENDOR_PART" || action === "RESOLVE_DIRECT_VENDOR_RECEIPT") {
    const authenticated=assertAuthenticatedUser(actor);
    if(action==="RESOLVE_DIRECT_VENDOR_RECEIPT"&&!isManager(authenticated))throw new Error("Only a manager can resolve direct vendor receipt exceptions.");
    const data=action==="RESOLVE_DIRECT_VENDOR_RECEIPT"?normalizeDirectVendorResolution(raw):normalizeDirectVendorReceipt(raw);
    const po=await context.repository.purchaseOrderById(context.organizationId,data.purchaseOrderId);
    if(!po)throw new Error("Purchase order was not found.");
    const user=await authorize(actor,"PARTS_OPERATIONS",true,po.locationId,{...context,enforceRollout:true});
    const grants=await context.foundationRepository.listCapabilityGrants(user.id,context.organizationId);
    for(const capability of ["PARTS_MANAGE","PARTS_VIEW","REPAIR_ORDER_VIEW"] as const){
      if(hasConstrainedReconGrant(grants,capability,po.locationId,context.now()))throw new Error("Unconstrained location capability required for direct vendor receiving.");
      assertVehicleCapability({actor:user,capability,grants,locationId:po.locationId,now:context.now()});
    }
    const prior=await context.repository.commandReceipt(context.organizationId,action,data.idempotencyKey,"PARTS_OPERATIONS");
    const version=prior?.expectedVersion??await context.repository.aggregateVersion(context.organizationId,"PARTS_OPERATIONS","PART_PURCHASE_ORDER",po.id);
    const commandData="reportException" in data&&!data.reportException?{purchaseOrderId:data.purchaseOrderId,repairOrderId:data.repairOrderId,vendorWorkId:data.vendorWorkId,partId:data.partId,quantity:data.quantity,receiver:data.receiver,deliveryReference:data.deliveryReference,receivedAt:data.receivedAt,idempotencyKey:data.idempotencyKey,confirmedUndamagedAtOrderedCost:true,reason:data.reason}:data;
    const input=command({actorUserId:user.id,commandType:action,domain:"PARTS_OPERATIONS",expectedVersion:version,idempotencyKey:data.idempotencyKey,locationId:po.locationId,organizationId:context.organizationId,payload:payload(commandData),reason:data.reason,subjectId:po.id,subjectType:"PART_PURCHASE_ORDER"});
    return "receiptId" in data?context.repository.resolveDirectVendorReceipt(input,data):context.repository.directVendorReceipt(input,data,procurementCommandId(context.organizationId,action,data.idempotencyKey));
  }
  if (action === "REVERSE_PART_RECEIPT") {
    assertAuthenticatedUser(actor);
    const receiptId = required(raw.receiptId, "Receipt ID", 100), repairOrderId = required(raw.repairOrderId, "Repair order", 100), purchaseOrderId = required(raw.subjectId, "Purchase order", 100), idempotencyKey = required(raw.idempotencyKey, "Request key", 200), reason = required(raw.reason, "Correction reason", 500);
    if (raw.confirmedMistakenReceipt !== true) throw new Error("Confirm this was a mistaken receipt, not a physical supplier return.");
    const po = await context.repository.purchaseOrderById(context.organizationId, purchaseOrderId);
    const site = await context.repository.receivedPartSite(context.organizationId, receiptId, repairOrderId);
    if (!po || !site || site.locationId !== po.locationId) throw new Error("Receipt and purchase order must belong to the same repair and store.");
    const user = await authorize(actor, "PARTS_OPERATIONS", true, po.locationId, context);
    if (!isManager(user)) throw new Error("Manager approval is required to reverse a receipt.");
    const grants = await context.foundationRepository.listCapabilityGrants(user.id, context.organizationId);
    for (const capability of ["PARTS_MANAGE", "PARTS_VIEW", "REPAIR_ORDER_VIEW"] as const) {
      if (hasConstrainedReconGrant(grants, capability, po.locationId, context.now())) throw new Error("Unconstrained store capability required.");
      assertVehicleCapability({ actor: user, capability, grants, locationId: po.locationId, now: context.now() });
    }
    const prior = await context.repository.commandReceipt(context.organizationId, action, idempotencyKey, "PARTS_OPERATIONS");
    const version = prior?.expectedVersion ?? await context.repository.aggregateVersion(context.organizationId, "PARTS_OPERATIONS", "PART_PURCHASE_ORDER", po.id);
    return context.repository.reverseReceipt(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", expectedVersion: version, idempotencyKey, locationId: po.locationId, organizationId: context.organizationId, payload: { receiptId, repairOrderId, confirmedMistakenReceipt: true }, reason, subjectId: po.id, subjectType: "PART_PURCHASE_ORDER" }), receiptId, repairOrderId);
  }
  if (action === "RECORD_RECEIVED_PART_OUTCOME") {
    assertAuthenticatedUser(actor);
    const data = normalizeReceivedPartOutcome(raw);
    const site = await context.repository.receivedPartSite(context.organizationId, data.receiptId, data.repairOrderId);
    if (!site) throw new Error("Receipt does not belong to this repair order.");
    const user = await authorize(actor, "PARTS_OPERATIONS", true, site.locationId, { ...context, enforceRollout: true });
    if (data.outcome === "VENDOR_DELIVERY") {
      const grants = await context.foundationRepository.listCapabilityGrants(user.id, context.organizationId);
      for(const capability of ["PARTS_MANAGE","PARTS_VIEW","REPAIR_ORDER_VIEW"] as const) {
        if (hasConstrainedReconGrant(grants,capability,site.locationId,context.now())) throw new Error("Vehicle capability required: unconstrained permissions for receipt-linked vendor delivery.");
        assertVehicleCapability({actor:user,capability,grants,locationId:site.locationId,now:context.now()});
      }
    }
    return context.repository.recordReceivedPartOutcome(command({
      organizationId: context.organizationId, locationId: site.locationId, actorUserId: user.id,
      domain: "PARTS_OPERATIONS", commandType: action, subjectType: "PART_RECEIPT_OUTCOME",
      subjectId: procurementCommandId(context.organizationId, action, data.idempotencyKey),
      idempotencyKey: data.idempotencyKey, reason: data.reason, payload: payload(data),
    }), data);
  }

  const shop = ["GENERATE_INVOICE_PACKAGE", "TRANSITION_INVOICE_HANDOFF", "CLOSE_REPAIR_ORDER", "REOPEN_REPAIR_ORDER"].includes(action);
  const subjectId = typeof raw.subjectId === "string" ? raw.subjectId.trim() : "";
  // Resolve exact older repair or purchase independently of the recent operational queue.
  const budgetAction = ["REQUEST_RECON_BUDGET_EXCEPTION", "DENY_RECON_BUDGET_EXCEPTION", "APPROVE_RECON_BUDGET_EXCEPTION"].includes(action);
  const sourcingId = ["CREATE_VENDOR", "CREATE_VENDOR_OFFER"].includes(action) && typeof raw.repairOrderId === "string" ? raw.repairOrderId : undefined;
  const exactRepairId = (budgetAction || (shop && action !== "TRANSITION_INVOICE_HANDOFF")) ? subjectId : sourcingId;
  const view = await context.repository.overview(context.organizationId, exactRepairId || undefined);
  const order = shop ? view.repairOrders.find((item) => item.id === (action === "TRANSITION_INVOICE_HANDOFF" ? itemInvoiceOrder(view.repairOrders, subjectId) : subjectId)) : null;
  const exactPurchase = ["RECEIVE_PURCHASE_ORDER", "TRANSITION_PURCHASE_ORDER", "REVISE_PURCHASE_ORDER", "CORRECT_PURCHASE_PART"].includes(action)
    ? view.purchaseOrders.find(item => item.id === subjectId) ?? await context.repository.purchaseOrderById(context.organizationId, subjectId) : null;
  const receivePurchaseOrder = action === "RECEIVE_PURCHASE_ORDER" ? exactPurchase : null;
  const purchaseOrder = ["TRANSITION_PURCHASE_ORDER", "REVISE_PURCHASE_ORDER", "CORRECT_PURCHASE_PART"].includes(action) ? exactPurchase : null;
  const newPurchase = action === "CREATE_PURCHASE_ORDER" ? normalizePurchaseOrder(raw) : null;
  const requisitionId = action === "SELECT_REQUISITION_OFFER" ? subjectId : newPurchase?.requisitionId;
  const requisition = requisitionId ? await context.repository.requisitionSite(context.organizationId, requisitionId) : null;
  if (requisitionId && !requisition) throw new Error("Requisition was not found.");
  const demand = action === "CREATE_REQUISITION"
    ? await context.repository.demandSite(context.organizationId, normalizeRequisition(raw).demandId)
    : null;
  if (action === "CREATE_REQUISITION" && !demand) throw new Error("Parts demand was not found.");
  const requisitionLocation = requisition?.demand.repairOrder.locationId;
  if (newPurchase && requisitionLocation && newPurchase.locationId !== requisitionLocation) {
    throw new Error("Purchase order location must match the requisition repair order location.");
  }
  const sourcingOrder = ["CREATE_VENDOR", "CREATE_VENDOR_OFFER"].includes(action) && typeof raw.repairOrderId === "string"
    ? view.repairOrders.find(item => item.id === raw.repairOrderId && !item.closedAt) : undefined;
  if (["CREATE_VENDOR", "CREATE_VENDOR_OFFER"].includes(action) && raw.repairOrderId && !sourcingOrder) throw new Error("Select an open repair order before recording a supplier.");
  const budgetOrder = budgetAction ? view.repairOrders.find(item => item.id === subjectId) : null;
  const locationId = receivePurchaseOrder?.locationId ?? purchaseOrder?.locationId ?? order?.locationId
    ?? requisitionLocation ?? demand?.repairOrder.locationId ?? newPurchase?.locationId ?? sourcingOrder?.locationId ?? budgetOrder?.locationId ?? null;
  const user = await authorize(actor, shop ? "SHOP_OPERATIONS" : "PARTS_OPERATIONS", true, locationId, context, { allowCoordinatorReceiving: action === "RECEIVE_PURCHASE_ORDER" });

  const receipt = shop ? await context.repository.commandReceipt?.(context.organizationId, action, String(raw.idempotencyKey ?? "")) : null;
  if (action === "GENERATE_INVOICE_PACKAGE") {
    const data = normalizeInvoicePackage(raw);
    if (!order) throw new Error("Repair order was not found.");
    const version = receipt?.expectedVersion ?? await context.repository.aggregateVersion(context.organizationId, "SHOP_OPERATIONS", "REPAIR_ORDER", order.id);
    return context.repository.generateInvoice(command({ actorUserId: user.id, commandType: action, domain: "SHOP_OPERATIONS", expectedVersion: version, idempotencyKey: data.idempotencyKey, locationId: order.locationId, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: order.id, subjectType: "REPAIR_ORDER" }), { ...data, createdByUserId: user.id });
  }
  if (action === "TRANSITION_INVOICE_HANDOFF") {
    const data = normalizeInvoiceHandoff(raw), invoice = view.repairOrders.flatMap((item) => item.invoicePackages).find((item) => item.id === subjectId);
    if (!invoice) throw new Error("Invoice-ready package was not found.");
    const owningOrder = view.repairOrders.find((item) => item.id === invoice.repairOrderId), version = receipt?.expectedVersion ?? await context.repository.aggregateVersion(context.organizationId, "SHOP_OPERATIONS", "SERVICE_INVOICE_PACKAGE", invoice.id);
    return context.repository.transitionInvoice(command({ actorUserId: user.id, commandType: action, domain: "SHOP_OPERATIONS", expectedVersion: version, idempotencyKey: data.idempotencyKey, locationId: owningOrder?.locationId, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: invoice.id, subjectType: "SERVICE_INVOICE_PACKAGE" }), invoice.id, data);
  }
  if (action === "CLOSE_REPAIR_ORDER" || action === "REOPEN_REPAIR_ORDER") {
    if (!order) throw new Error("Repair order was not found.");
    const data = action === "CLOSE_REPAIR_ORDER" ? normalizeClose(raw) : normalizeReopen(raw), version = receipt?.expectedVersion ?? await context.repository.aggregateVersion(context.organizationId, "SHOP_OPERATIONS", "REPAIR_ORDER", order.id);
    const enterprise = command({ actorUserId: user.id, commandType: action, domain: "SHOP_OPERATIONS", expectedVersion: version, idempotencyKey: data.idempotencyKey, locationId: order.locationId, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: order.id, subjectType: "REPAIR_ORDER" });
    return action === "CLOSE_REPAIR_ORDER" ? context.repository.closeOrder(enterprise, data as ReturnType<typeof normalizeClose>) : context.repository.reopenOrder(enterprise, data);
  }

  const retryKey = String(raw.idempotencyKey ?? "").trim();
  const createsProcurementRecord = ["CREATE_VENDOR", "CREATE_VENDOR_OFFER", "CREATE_REQUISITION", "CREATE_PURCHASE_ORDER"].includes(action);
  const priorProcurement = createsProcurementRecord || action === "SELECT_REQUISITION_OFFER"
    ? await context.repository.commandReceipt?.(context.organizationId, action, retryKey, "PARTS_OPERATIONS")
    : null;
  const id = createsProcurementRecord
    ? priorProcurement?.subjectId ?? procurementCommandId(context.organizationId, action, retryKey)
    : randomUUID();
  if (action === "CREATE_VENDOR") {
    const data = normalizeVendor(raw); return context.repository.createVendor(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", idempotencyKey: data.idempotencyKey, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: id, subjectType: "PART_VENDOR" }), { ...data, createdByUserId: user.id });
  }
  if (action === "CREATE_VENDOR_OFFER") {
    const data = normalizeOffer(raw); return context.repository.createOffer(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", idempotencyKey: data.idempotencyKey, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: id, subjectType: "PART_VENDOR_OFFER" }), data);
  }
  if (action === "CREATE_INTERCHANGE") {
    const data = normalizeInterchange(raw); return context.repository.createInterchange(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", idempotencyKey: data.idempotencyKey, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: id, subjectType: "PART_INTERCHANGE" }), { ...data, approvedByUserId: user.id });
  }
  if (action === "CREATE_REQUISITION") {
    const data = normalizeRequisition(raw);
    return context.repository.createRequisition(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", locationId: priorProcurement ? priorProcurement.locationId : locationId, idempotencyKey: data.idempotencyKey, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: id, subjectType: "PART_REQUISITION" }), { ...data, createdByUserId: user.id });
  }
  if (action === "SELECT_REQUISITION_OFFER") {
    const data = normalizeOfferSelection(raw);
    if (!requisition) throw new Error("Requisition was not found.");
    const version = priorProcurement?.expectedVersion ?? await context.repository.aggregateVersion(context.organizationId, "PARTS_OPERATIONS", "PART_REQUISITION", requisition.id);
    return context.repository.selectOffer(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", locationId: priorProcurement ? priorProcurement.locationId : locationId, expectedVersion: version, idempotencyKey: data.idempotencyKey, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: requisition.id, subjectType: "PART_REQUISITION" }), requisition.id, data);
  }
  if (action === "CREATE_PURCHASE_ORDER") {
    const data = normalizePurchaseOrder(raw); return context.repository.createPurchaseOrder(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", idempotencyKey: data.idempotencyKey, locationId: data.locationId, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: id, subjectType: "PART_PURCHASE_ORDER" }), { ...data, createdByUserId: user.id });
  }
  if (action === "TRANSITION_PURCHASE_ORDER") {
    const record = purchaseOrder; if (!record) throw new Error("Purchase order was not found.");
    const prior = await context.repository.commandReceipt?.(context.organizationId, action, retryKey, "PARTS_OPERATIONS");
    const data = normalizePurchaseTransition(raw, record.status, Boolean(prior)), version = prior?.expectedVersion ?? await context.repository.aggregateVersion(context.organizationId, "PARTS_OPERATIONS", "PART_PURCHASE_ORDER", record.id);
    return context.repository.transitionPurchaseOrder(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", expectedVersion: version, idempotencyKey: data.idempotencyKey, locationId: record.locationId, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: record.id, subjectType: "PART_PURCHASE_ORDER" }), record.id, { ...data, allowFinalAuthoritySelfApproval: data.toStatus === "APPROVED" && isManager(user) });
  }
  if (action === "CORRECT_PURCHASE_PART") {
    const record = purchaseOrder;
    if (!record) throw new Error("Purchase order was not found.");
    const data = normalizePurchasePartCorrection(raw);
    const prior = await context.repository.commandReceipt?.(context.organizationId, action, data.idempotencyKey, "PARTS_OPERATIONS");
    const version = prior?.expectedVersion ?? await context.repository.aggregateVersion(context.organizationId, "PARTS_OPERATIONS", "PART_PURCHASE_ORDER", record.id);
    return context.repository.correctPurchasePart(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", expectedVersion: version, idempotencyKey: data.idempotencyKey, locationId: record.locationId, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: record.id, subjectType: "PART_PURCHASE_ORDER" }), record.id, data);
  }
  if (action === "REVISE_PURCHASE_ORDER") {
    const record = purchaseOrder; if (!record) throw new Error("Purchase order was not found."); const data = normalizePurchaseRevision(raw, record.status), version = await context.repository.aggregateVersion(context.organizationId, "PARTS_OPERATIONS", "PART_PURCHASE_ORDER", record.id);
    return context.repository.revisePurchaseOrder(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", expectedVersion: version, idempotencyKey: data.idempotencyKey, locationId: record.locationId, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: record.id, subjectType: "PART_PURCHASE_ORDER" }), record.id, data);
  }
  if (budgetAction) {
    const repairOrder = budgetOrder;
    if (!repairOrder) throw new Error("Repair order was not found.");
    if (repairOrder.closedAt) throw new Error("This repair order is closed.");
    if (partsProcurementType(repairOrder) !== "INVENTORY_RECON") throw new Error("Recon budget approvals apply only to internal inventory repairs. Customer purchases use the customer repair order.");
    if (!repairOrder.inventoryUnit?.id) throw new Error("This repair order is not linked to an inventory unit, so a recon budget exception cannot be recorded here.");
    if (action !== "REQUEST_RECON_BUDGET_EXCEPTION" && !isManager(user)) throw new Error("A manager or authorized approver is required to decide a recon budget exception.");

    const increaseByCents = integer(raw.increaseByCents, "Increase amount");
    const currentMaxReconBudgetCents = recordedReconBudget(repairOrder)?.estimatedReconBudgetCents ?? null;
    const exceptionReason = required(raw.reason, "Reason", 500);
    const nextBudgetCents = (currentMaxReconBudgetCents ?? 0) + increaseByCents;
    if (increaseByCents <= 0 || nextBudgetCents > 2147483647) throw new Error("Enter a positive allowance within the supported range.");
    const appraisalSnapshot = snapshot(repairOrder.inventoryUnit.acquisitionCase?.appraisalSnapshot);
    const latestAppraisal = repairOrder.inventoryUnit.acquisitionAppraisals?.[0] ?? null;
    const expectedRetailCents = centsFrom(appraisalSnapshot.expectedRetailCents) ?? centsFrom(latestAppraisal?.estimatedRetailCents) ?? null;
    const estimatedFeesCents = centsFrom(appraisalSnapshot.estimatedFeesCents);
    const decisionStatus = action === "APPROVE_RECON_BUDGET_EXCEPTION" ? "APPROVED" : action === "DENY_RECON_BUDGET_EXCEPTION" ? "DECLINED" : "RECOMMENDED";
    const requestType = action === "APPROVE_RECON_BUDGET_EXCEPTION" ? "RECON_BUDGET_EXCEPTION_APPROVED" : action === "DENY_RECON_BUDGET_EXCEPTION" ? "RECON_BUDGET_EXCEPTION_DENIED" : "RECON_BUDGET_EXCEPTION_REQUESTED";

    const record = await recordAcquisitionAppraisal(user, repairOrder.inventoryUnit.id, {
      comparableSnapshot: { ...snapshot(appraisalSnapshot.comparableSnapshot), approvedFrom: "service-close-parts", repairOrderId: repairOrder.id },
      conditionSummary: {
        decidedAt: context.now().toISOString(),
        decidedByUserId: user.id,
        decidedByUserName: user.name,
        increaseByCents,
        previousEstimatedReconCents: currentMaxReconBudgetCents,
        reason: exceptionReason,
        repairOrderId: repairOrder.id,
        repairOrderNumber: repairOrder.repairOrderNumber,
        requestType,
      },
      confidence: "UNKNOWN",
      decisionStatus,
      estimatedFeesCents: estimatedFeesCents ?? undefined,
      estimatedReconCents: action === "APPROVE_RECON_BUDGET_EXCEPTION" ? nextBudgetCents : currentMaxReconBudgetCents ?? undefined,
      estimatedRetailCents: expectedRetailCents ?? undefined,
      evidenceObjectIds: [`recon-budget-exception:${repairOrder.repairOrderNumber}`, `${decisionStatus.toLowerCase()}-by:${user.id}`],
    });

    return {
      duplicate: false,
      result: {
        decisionStatus,
        id: record.id,
        increaseByCents,
        inventoryUnitId: repairOrder.inventoryUnit.id,
        nextBudgetCents: action === "APPROVE_RECON_BUDGET_EXCEPTION" ? nextBudgetCents : currentMaxReconBudgetCents,
        repairOrderId: repairOrder.id,
        repairOrderNumber: repairOrder.repairOrderNumber,
      },
      version: record.version,
    };
  }
  if (action === "RECEIVE_PURCHASE_ORDER") {
    const record = receivePurchaseOrder; if (!record) throw new Error("Purchase order was not found.");
    const data = normalizeReceipt(raw);
    const receiptData = raw.strictRemaining === true ? { ...data, strictRemaining: true } : data;
    // Authorization above still applies on retries. Reuse the original version so
    // an identical command hashes identically after the order has advanced.
    const priorReceipt = await context.repository.commandReceipt?.(context.organizationId, action, data.idempotencyKey, "PARTS_OPERATIONS");
    const version = priorReceipt?.expectedVersion ?? await context.repository.aggregateVersion(context.organizationId, "PARTS_OPERATIONS", "PART_PURCHASE_ORDER", record.id);
    return context.repository.receivePurchaseOrder(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", expectedVersion: version, idempotencyKey: data.idempotencyKey, locationId: record.locationId, organizationId: context.organizationId, payload: payload(receiptData), reason: data.reason, subjectId: record.id, subjectType: "PART_PURCHASE_ORDER" }), record.id, { ...receiptData, receiptId: id, receivedByUserId: user.id });
  }
  if (action === "RESOLVE_RECEIVING_DISCREPANCY") {
    const record = view.discrepancies.find((item) => item.id === subjectId); if (!record) throw new Error("Receiving discrepancy was not found."); const data = normalizeDiscrepancyResolution(raw), version = await context.repository.aggregateVersion(context.organizationId, "PARTS_OPERATIONS", "PART_RECEIVING_DISCREPANCY", record.id);
    return context.repository.resolveDiscrepancy(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", expectedVersion: version, idempotencyKey: data.idempotencyKey, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: record.id, subjectType: "PART_RECEIVING_DISCREPANCY" }), record.id, { ...data, resolvedByUserId: user.id });
  }
  if (action === "RECORD_PART_CUSTODY") {
    const data = normalizeCustody(raw); return context.repository.recordCustody(command({ actorUserId: user.id, commandType: `${action}_${data.type}`, domain: "PARTS_OPERATIONS", idempotencyKey: data.idempotencyKey, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: id, subjectType: "PART_CUSTODY_EVENT" }), { ...data, actorUserId: user.id });
  }
  if (action === "CREATE_PART_TRANSFER") {
    const data = normalizeTransfer(raw); return context.repository.createTransfer(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", idempotencyKey: data.idempotencyKey, locationId: data.locationId, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: id, subjectType: "PART_TRANSFER" }), { ...data, createdByUserId: user.id });
  }
  if (action === "TRANSITION_PART_TRANSFER") {
    const record = view.transfers.find((item) => item.id === subjectId); if (!record) throw new Error("Part transfer was not found."); const data = normalizeTransferTransition(raw, record.status), version = await context.repository.aggregateVersion(context.organizationId, "PARTS_OPERATIONS", "PART_TRANSFER", record.id);
    return context.repository.transitionTransfer(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", expectedVersion: version, idempotencyKey: data.idempotencyKey, locationId: record.locationId, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: record.id, subjectType: "PART_TRANSFER" }), record.id, { ...data, actorUserId: user.id });
  }
  if (action === "CREATE_PART_RECOVERY") {
    const data = normalizeRecovery(raw); return context.repository.createRecovery(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", idempotencyKey: data.idempotencyKey, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: id, subjectType: "PART_RECOVERY" }), { ...data, createdByUserId: user.id });
  }
  if (action === "TRANSITION_PART_RECOVERY") {
    const record = view.recoveries.find((item) => item.id === subjectId); if (!record) throw new Error("Part recovery was not found."); const data = normalizeRecoveryTransition(raw, record.status), version = await context.repository.aggregateVersion(context.organizationId, "PARTS_OPERATIONS", "PART_RECOVERY", record.id);
    return context.repository.transitionRecovery(command({ actorUserId: user.id, commandType: action, domain: "PARTS_OPERATIONS", expectedVersion: version, idempotencyKey: data.idempotencyKey, organizationId: context.organizationId, payload: payload(data), reason: data.reason, subjectId: record.id, subjectType: "PART_RECOVERY" }), record.id, { ...data, actorUserId: user.id });
  }
  throw new Error("Service-close and parts action is not supported.");
}

function itemInvoiceOrder(repairOrders: Array<{ id: string; invoicePackages: Array<{ id: string }> }>, invoiceId: string) {
  return repairOrders.find((item) => item.invoicePackages.some((invoice) => invoice.id === invoiceId))?.id ?? "";
}
