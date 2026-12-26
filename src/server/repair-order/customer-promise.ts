import type { Prisma, PrismaClient } from "@prisma/client";

export const PROMISE_DOMAIN="SHOP_OPERATIONS";
export const PROMISE_SUBJECT="REPAIR_CUSTOMER_PROMISE";
export const PROMISE_COMMAND="RECORD_CUSTOMER_PROMISE_REVISION";
export const PROMISE_EVENT=`${PROMISE_COMMAND}_COMPLETED`;
const CHANNELS=["PHONE","IN_PERSON","SMS","EMAIL"] as const;
export type PromiseChannel=typeof CHANNELS[number];
export type PromiseOrderIdentity={id:string;locationId:string;serviceVisitId:string;customerId:string|null;openedAt:Date;originalPromiseAt:Date|null};
export type PromiseRevision={version:number;promisedAt:string;priorPromiseAt:string|null;occurredAt:string;actorUserId:string;channel:PromiseChannel;reason:string;contactEvidence:string};
export type CustomerPromiseHistory={state:"ORIGINAL"|"REVISED"|"UNAVAILABLE";version:number;originalPromiseAt:string|null;currentPromiseAt:string|null;revisions:PromiseRevision[]};
export type PromiseRevisionRequest={expectedVersion:number;idempotencyKey:string;promisedAt:string;channel:PromiseChannel;reason:string;contactEvidence:string;customerContactConfirmed:true};
const obj=(value:unknown)=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;
const iso=(value:Date|null)=>value?.toISOString()??null;
const date=(value:unknown)=>typeof value==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value?new Date(value):null;
const text=(value:unknown,max:number)=>typeof value==="string"&&value.trim().length>0&&value.trim().length<=max?value.trim():null;
const channel=(value:unknown):value is PromiseChannel=>CHANNELS.some(c=>c===value);
export function normalizePromiseRevision(value:unknown):PromiseRevisionRequest {
  const raw=obj(value);
  if(!raw||Object.keys(raw).some(k=>!["expectedVersion","idempotencyKey","promisedAt","channel","reason","contactEvidence","customerContactConfirmed"].includes(k))) throw new Error("Invalid customer promise revision.");
  const promisedAt=date(raw.promisedAt),reason=text(raw.reason,500),contactEvidence=text(raw.contactEvidence,300);
  if(!promisedAt||!reason||!contactEvidence||!channel(raw.channel)||raw.customerContactConfirmed!==true||typeof raw.expectedVersion!=="number"||!Number.isSafeInteger(raw.expectedVersion)||raw.expectedVersion<0||typeof raw.idempotencyKey!=="string"||!/^[-\w]{1,120}$/.test(raw.idempotencyKey))throw new Error("A valid promise date, current revision, reason, customer contact evidence and confirmation are required.");
  return {expectedVersion:raw.expectedVersion,idempotencyKey:raw.idempotencyKey,promisedAt:promisedAt.toISOString(),channel:raw.channel,reason,contactEvidence,customerContactConfirmed:true};
}
export type PromiseRevisionSnapshot={repairOrderId:string;locationId:string;serviceVisitId:string;customerId:string;originalPromiseAt:string|null;priorPromiseAt:string|null;promisedAt:string;version:number;channel:PromiseChannel;reason:string;contactEvidence:string;customerContactConfirmed:true};
export const promiseEventSelect={aggregateId:true,aggregateVersion:true,locationId:true,occurredAt:true,payload:true,command:{select:{subjectId:true,locationId:true,expectedVersion:true,resultingVersion:true,status:true,actorUserId:true,resultSnapshot:true,organizationId:true,domain:true,subjectType:true,commandType:true}}} as const;
export type PromiseEvidenceEvent=Prisma.EnterpriseDomainEventGetPayload<{select:typeof promiseEventSelect}>;
/** Exact chain only. Missing, conflicting, out-of-scope and implausible evidence is unavailable, not interpreted. */
export function resolvePromiseHistory(order:PromiseOrderIdentity,aggregateVersion:number,events:PromiseEvidenceEvent[],organizationId:string,asOf:Date):CustomerPromiseHistory {
  const original=iso(order.originalPromiseAt),unknown:CustomerPromiseHistory={state:"UNAVAILABLE",version:aggregateVersion,originalPromiseAt:original,currentPromiseAt:null,revisions:[]};
  if(!Number.isSafeInteger(aggregateVersion)||aggregateVersion<0||aggregateVersion!==events.length||events.length>200) return unknown;
  if(!events.length)return {state:"ORIGINAL",version:0,originalPromiseAt:original,currentPromiseAt:original,revisions:[]};
  let latest=original,priorTime=order.openedAt;
  const revisions:PromiseRevision[]=[];
  for(const event of [...events].sort((a,b)=>a.aggregateVersion-b.aggregateVersion)){
    const version=revisions.length+1,payload=obj(event.payload),result=obj(payload?.result),command=event.command,snapshot=obj(command.resultSnapshot),promisedAt=date(result?.promisedAt);
    if(!order.customerId||!result||!snapshot||!promisedAt||+promisedAt<=+event.occurredAt||event.occurredAt<priorTime||event.occurredAt>asOf||event.aggregateVersion!==version||event.aggregateId!==order.id||event.locationId!==order.locationId||command.subjectId!==order.id||command.locationId!==order.locationId||command.organizationId!==organizationId||command.status!=="SUCCEEDED"||command.domain!==PROMISE_DOMAIN||command.subjectType!==PROMISE_SUBJECT||command.commandType!==PROMISE_COMMAND||command.expectedVersion!==version-1||command.resultingVersion!==version||result.repairOrderId!==order.id||result.serviceVisitId!==order.serviceVisitId||result.locationId!==order.locationId||result.customerId!==order.customerId||result.version!==version||result.originalPromiseAt!==original||result.priorPromiseAt!==latest||result.customerContactConfirmed!==true||!channel(result.channel)||!text(result.reason,500)||!text(result.contactEvidence,300)||!command.actorUserId||Object.keys(result).length!==Object.keys(snapshot).length||Object.keys(result).some(k=>result[k]!==snapshot[k]))return unknown;
    const revision={version,promisedAt:promisedAt.toISOString(),priorPromiseAt:latest,occurredAt:event.occurredAt.toISOString(),actorUserId:command.actorUserId,channel:result.channel,reason:String(result.reason),contactEvidence:String(result.contactEvidence)};
    revisions.push(revision);latest=revision.promisedAt;priorTime=event.occurredAt;
  }
  return {state:"REVISED",version:aggregateVersion,originalPromiseAt:original,currentPromiseAt:latest,revisions};
}
export function revisedPromiseAtCompletion(history:CustomerPromiseHistory|undefined,completedAt:Date){
  if(history?.state!=="REVISED")return null;
  return [...history.revisions].reverse().find(r=>new Date(r.occurredAt)<=completedAt)??null;
}
/** Bulk exact scoped read. The per-order write cap bounds history at 200. */
export async function readCustomerPromiseHistories(db:PrismaClient|Prisma.TransactionClient,organizationId:string,orders:PromiseOrderIdentity[],now=new Date()){
  if(!orders.length)return new Map<string,CustomerPromiseHistory>();
  const ids=orders.map(o=>o.id), locations=[...new Set(orders.map(o=>o.locationId))];
  const [aggregates,events]=await Promise.all([
    db.enterpriseAggregateVersion.findMany({where:{organizationId,domain:PROMISE_DOMAIN,subjectType:PROMISE_SUBJECT,subjectId:{in:ids}},select:{subjectId:true,locationId:true,version:true}}),
    db.enterpriseDomainEvent.findMany({where:{organizationId,domain:PROMISE_DOMAIN,aggregateType:PROMISE_SUBJECT,aggregateId:{in:ids},locationId:{in:locations},eventType:PROMISE_EVENT},select:promiseEventSelect,orderBy:{aggregateVersion:"asc"}}),
  ]);
  const byAggregate=new Map(aggregates.map(a=>[a.subjectId,a])),byEvent=new Map<string,PromiseEvidenceEvent[]>();
  for(const event of events){const list=byEvent.get(event.aggregateId)??[];list.push(event);byEvent.set(event.aggregateId,list);}
  return new Map(orders.map(o=>{const a=byAggregate.get(o.id),rows=byEvent.get(o.id)??[];return [o.id,resolvePromiseHistory(o,a&&a.locationId!==o.locationId?-1:a?.version??0,rows,organizationId,now)] as const;}));
}
