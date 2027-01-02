import { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { prisma } from "@/server/db/client";
import { canUseOwnDeals, isManager } from "@/server/policies/access";
import { getRetailDmsAccess } from "./access";
import { retailOwnedDraftWhere, type RetailScope } from "./workbench-scope";
import { checkRevision, ProductOperationsError, validateProductCommand } from "./products-domain";

type Database = Prisma.TransactionClient;
async function access(actor: AuthenticatedUser) {
  const scope = await getRetailDmsAccess(actor);
  if (!scope || !canUseOwnDeals(actor) || !resolveCrmNextAccess(actor, { ownDeals: true }).allowed)
    throw new ProductOperationsError("Products workspace access is unavailable.", 403);
  const canManage = isManager(actor);
  return { scope, canManage };
}
function store(scope: RetailScope) { return { organizationId: scope.organizationId, locationId: scope.locationId }; }
const dealSelect = {
  id: true, dealNumber: true, customerId: true, vehicleReference: true, status: true,
  continuity: { select: { customerId: true, vehicleId: true, inventoryUnit: { select: { vehicleId: true } } } }
} satisfies Prisma.DealDeskDraftSelect;
type VisibleDeal = Prisma.DealDeskDraftGetPayload<{select: typeof dealSelect}>;
function hasContinuity(deal: VisibleDeal) {
  return Boolean(deal.continuity?.inventoryUnit && deal.customerId && deal.customerId === deal.continuity.customerId
    && deal.continuity.vehicleId === deal.continuity.inventoryUnit.vehicleId);
}
const productSelect = {
  id:true, revision:true, code:true, name:true, category:true, providerId:true, pricingMethod:true, priceCents:true, costCents:true,
  pathways:true, fitment:true, taxBasis:true, installationRequired:true, terms:true, status:true
} satisfies Prisma.RetailProductCatalogEntrySelect;
const providerSelect = {id:true, revision:true, name:true, category:true, contact:true, reference:true, status:true} satisfies Prisma.RetailProductProviderSelect;
const caseSelect = {id:true, revision:true, dealId:true, kind:true, name:true, reference:true, notes:true, status:true} satisfies Prisma.RetailProductCaseSelect;
export async function readRetailProducts(actor: AuthenticatedUser, dealNumber?: number) {
  const { scope, canManage } = await access(actor);
  return prisma.$transaction(async db => {
    const visible = retailOwnedDraftWhere(scope);
    const [products, providers, cases, deals] = await Promise.all([
      db.retailProductCatalogEntry.findMany({where:store(scope), select:productSelect, orderBy:[{name:"asc"},{id:"asc"}]}),
      db.retailProductProvider.findMany({where:store(scope), select:providerSelect, orderBy:[{name:"asc"},{id:"asc"}]}),
      db.retailProductCase.findMany({where:{...store(scope),deal:{is:visible}},select:{...caseSelect,deal:{select:dealSelect}},orderBy:[{updatedAt:"desc"},{id:"asc"}]}),
      db.dealDeskDraft.findMany({where:{AND:[visible,...(dealNumber===undefined?[]:[{dealNumber}])]},select:dealSelect,orderBy:[{updatedAt:"desc"},{id:"asc"}],take:100})
    ]);
    // Check continuity on both choices and existing cases. Never expose stale associations.
    const authorized = cases.filter(c=>hasContinuity(c.deal));
    const choices = new Map([...deals.filter(hasContinuity), ...authorized.map(c=>c.deal)].map(d=>[
      d.id, {id:d.id, dealNumber:d.dealNumber, status:d.status, vehicleReference:d.vehicleReference}
    ]));
    return { canManage, canFollowUp:true, products: products.map(p=>({ ...p, costCents:canManage?p.costCents:null })), providers,
      cases:authorized.map(({deal,...c})=>({...c,dealNumber:deal.dealNumber})), deals:[...choices.values()] };
  }, {isolationLevel:"RepeatableRead"});
}
async function audit(db: Database, scope: RetailScope, entityType: string, after: Prisma.InputJsonObject, before: Prisma.InputJsonObject | null, revision: number, id: string) {
  await db.retailProductAuditEvent.create({ data: { ...store(scope), entityType, entityId:id,
    revision, actorUserId:scope.userId, snapshot:{ before, after } } });
}
function requireUpdate(count: number) {
  if (count !== 1) throw new ProductOperationsError("Record changed. Refresh and review the current revision.",409);
}
export async function saveRetailProducts(actor: AuthenticatedUser, input: unknown) {
  const { scope, canManage } = await access(actor);
  const command = validateProductCommand(input);
  if (command.action !== "saveCase" && !canManage) throw new ProductOperationsError("Manager permission is required.",403);
  const location = store(scope), actorUpdate = {updatedByUserId:scope.userId};
  try {
    return await prisma.$transaction(async db => {
      if (command.action === "saveProduct") {
        const requested = command.record, {id,revision,...fields} = requested;
        const where = {id,...location};
        const existing = await db.retailProductCatalogEntry.findFirst({where,select:productSelect});
        const mode = checkRevision(existing, requested, ["code"]);
        if (mode === "replay") return {ok:true};
        if (fields.providerId) {
          const provider = await db.retailProductProvider.findFirst({where:{id:fields.providerId,...location},select:{status:true}});
          if (!provider || (fields.status==="ACTIVE" && provider.status!=="ACTIVE")) throw new ProductOperationsError("Choose an approved provider in this store.");
        }
        if (mode === "create") await db.retailProductCatalogEntry.create({data:{id,...location,...fields,...actorUpdate,createdByUserId:scope.userId}});
        else requireUpdate((await db.retailProductCatalogEntry.updateMany({where:{...where,revision},data:{...fields,...actorUpdate,revision:{increment:1}}})).count);
        await audit(db,scope,"PRODUCT",{...requested,revision:revision+1},existing,revision+1,id);
      } else if (command.action === "saveProvider") {
        const requested = command.record, {id,revision,...fields} = requested;
        const where = {id,...location};
        const existing = await db.retailProductProvider.findFirst({where,select:providerSelect});
        const mode = checkRevision(existing,requested,[]);
        if (mode === "replay") return {ok:true};
        if (fields.status!=="ACTIVE" && await db.retailProductCatalogEntry.findFirst({where:{...location,providerId:id,status:"ACTIVE"},select:{id:true}}))
          throw new ProductOperationsError("Deactivate this provider's active products before changing its status.",409);
        if (mode === "create") await db.retailProductProvider.create({data:{id,...location,...fields,...actorUpdate,createdByUserId:scope.userId}});
        else requireUpdate((await db.retailProductProvider.updateMany({where:{...where,revision},data:{...fields,...actorUpdate,revision:{increment:1}}})).count);
        await audit(db,scope,"PROVIDER",{...requested,revision:revision+1},existing,revision+1,id);
      } else {
        const requested = command.record, {id,revision,...fields} = requested;
        const visible = retailOwnedDraftWhere(scope);
        const deal = await db.dealDeskDraft.findFirst({where:{AND:[visible,{id:fields.dealId}]},select:dealSelect});
        if (!deal || !hasContinuity(deal)) throw new ProductOperationsError("Choose a deal available through your current authorized work.",403);
        const where = {id,...location};
        const existing = await db.retailProductCase.findFirst({where,select:caseSelect});
        const mode = checkRevision(existing,requested,["dealId","kind"]);
        if (mode === "replay") return {ok:true};
        if (fields.status==="RESOLVED" && existing?.status==="FOLLOW_UP" && existing.reference===fields.reference && existing.notes===fields.notes)
          throw new ProductOperationsError("Record the authoritative resolution evidence and disposition before marking follow-up resolved.");
        if (mode === "create") await db.retailProductCase.create({data:{id,...location,...fields,...actorUpdate,createdByUserId:scope.userId}});
        else requireUpdate((await db.retailProductCase.updateMany({where:{...where,revision},data:{...fields,...actorUpdate,revision:{increment:1}}})).count);
        await audit(db,scope,"CASE",{...requested,revision:revision+1},existing,revision+1,id);
      }
      return {ok:true};
    },{isolationLevel:"Serializable"});
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002","P2003","P2034"].includes(error.code))
      throw new ProductOperationsError("Record conflicts with another change or duplicate code/reference. Refresh before retrying.",409);
    throw error;
  }
}
