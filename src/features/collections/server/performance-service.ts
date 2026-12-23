import type { AuthenticatedUser } from "@/server/auth/store";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { addDays, chicagoDateTime, chicagoToday, dateOnly, toYmd } from "../domain/money-dates";
import { AGING_BANDS, DETAILED_AGING_BANDS, agingSummary, agingMovement, installmentPerformance, performanceRange, receiptPerformance, receiptWindows, targetPeriod, percentage, RIGHT_PARTY_OUTCOMES, type PerformanceRange } from "../domain/performance";
import { summarizePaymentPerformance } from "../domain/payment-performance";
import { hasRecordedLedgerProvenance, normalizeEvidenceReference } from "../domain/ledger-provenance";
import { collectionsAccess, recordAccountEvent } from "./access";
import { findAccount, visibilityWhere } from "./account-service";
import { loadLedger, termsFrom } from "./ledger-service";
import { replayLedger } from "../domain/ledger";
import { loadCollectionsSettings } from "./settings-store";
import { loadReceiptRegisterRows } from "./payment-register";
import { collidingNativeReferenceIds, loadNativeReferences } from "./source-evidence";

type Db = Prisma.TransactionClient;
const readOptions = { isolationLevel: "RepeatableRead", timeout: 90_000 } as const;
const TARGET = "COLLECTIONS_PERFORMANCE_TARGET";
const MAX_PERIOD_RECEIPTS = 20000;
function rangeFor(raw: Record<string, unknown>) {
  try { return performanceRange(raw, chicagoToday()); }
  catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Invalid reporting period."); }
}
const eventWindow = (range: PerformanceRange) => ({ gte: chicagoDateTime(range.from, "00:00"), lt: chicagoDateTime(addDays(range.to, 1), "00:00") });
const dayWindow = (range: PerformanceRange) => ({ gte: dateOnly(range.from), lte: dateOnly(range.to) });
const historicalSource = (organizationId: string) => ({ organizationId, importRun: { organizationId, status: "COMMITTED" as const, profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS" } });
// Current operational scope, even when reading a historical source report. Never
// treat an account in recovery, closed or charged off today as routine aging.
const routineAccounts = (org: string, visible: Prisma.CollectionAccountWhereInput): Prisma.CollectionAccountWhereInput => ({
  AND:[{organizationId:org},visible,{archivedAt:null,closedStatus:null,status:{notIn:["REPO_ASSIGNED","REPOSSESSED","PAID_OFF","CLOSED","BANKRUPTCY_FROZEN"]},chargeOffs:{none:{organizationId:org,status:"APPROVED"}}}]
});
const sourceRun = (db:Db,org:string,range:PerformanceRange) => db.collectionsImportRun.findFirst({ where:{organizationId:org,profileKey:"DEALERCENTER_ACTIVE_ACCOUNTS",status:"COMMITTED",asOfDate:{lte:dateOnly(range.to)}},orderBy:[{asOfDate:"desc"},{committedAt:"desc"},{id:"desc"}],select:{id:true,asOfDate:true,totalRows:true}});
const sourceScope = (org:string,runId:string,account:Prisma.CollectionAccountWhereInput):Prisma.CollectionAccountSnapshotWhereInput => ({organizationId:org,importRunId:runId,account});

/** Report-date drill-down; never substitute a current queue for historical rows. */
export async function getPerformanceAgingDetail(actor:AuthenticatedUser|null,raw:Record<string,unknown>){
  const range=rangeFor(raw), band=DETAILED_AGING_BANDS.find(b=>b.key===raw.aging)??AGING_BANDS.find(b=>b.key===raw.aging);
  if(!band)throw new CollectionsError("Choose a reporting aging band.");
  const page=Number(raw.page??1);
  if(!Number.isSafeInteger(page)||page<1||page>1000)throw new CollectionsError("Invalid report page.");
  return prisma.$transaction(async db=>{
    const access=await collectionsAccess(actor,"VIEW_DASHBOARD",db),org=access.organizationId;
    const visible=await visibilityWhere(access,db);
    const collector=access.role==="ADMIN"&&typeof raw.collector==="string"&&raw.collector?raw.collector.slice(0,120):null;
    const run=await sourceRun(db,org,range);
    if(!run||run.id!==raw.runId)throw new CollectionsError("Report changed. Refresh the performance report.",409);
    const where:Prisma.CollectionAccountSnapshotWhereInput={...sourceScope(org,run.id,routineAccounts(org,{AND:[visible,...(collector?[{assignedCollectorUserId:collector}]:[])]})),daysPastDue:{gte:band.min,...(Number.isFinite(band.max)?{lte:band.max}:{})}};
    const [count,rows]=await Promise.all([db.collectionAccountSnapshot.count({where}),db.collectionAccountSnapshot.findMany({where,orderBy:[{daysPastDue:"desc"},{accountId:"asc"}],skip:(page-1)*30,take:30,select:{accountId:true,daysPastDue:true,totalBalanceCents:true,amountDueCents:true,account:{select:{buyerNameRaw:true,dealNumber:true,stockNumberRaw:true}}}})]);
    return {date:toYmd(run.asOfDate),band:band.label,count,page,rows};
  },readOptions);
}

/** Same evidence gate as account analytics. Bulk reads avoid a per-account
 * database round trip; only native, original, traceable schedules qualify. */
function timingEligible(l: Pick<Awaited<ReturnType<typeof loadLedger>>,"contract"|"schedules"|"transactions"|"state">,org:string,accountId:string,asOf:string,collisions:Set<string>){
  const entries=l.transactions.filter(t=>toYmd(t.effectiveDate)!<=asOf);
  const references=new Set<string>(),reversed=new Set<string>(),byId=new Map(entries.map(t=>[t.id,t]));
  let distinct=true;
  for(const t of entries.filter(t=>["PAYMENT","PAYOFF","SIDE_NOTE_PAYMENT","PAYMENT_REVERSAL","RETURNED_PAYMENT"].includes(t.type))){
    const isReturn=["PAYMENT_REVERSAL","RETURNED_PAYMENT"].includes(t.type);
    const key=(isReturn?"return:":"receipt:")+normalizeEvidenceReference(t.referenceNumber??"");
    if(!hasRecordedLedgerProvenance(t,l.contract.id)||references.has(key)||collisions.has(t.id)||t.amountCents<=0)distinct=false;
    if(isReturn){const original=t.reversesTransactionId?byId.get(t.reversesTransactionId):null;if(!original||!["PAYMENT","PAYOFF","SIDE_NOTE_PAYMENT"].includes(original.type)||original.amountCents!==t.amountCents||original.effectiveDate>t.effectiveDate||reversed.has(original.id))distinct=false;else reversed.add(original.id);}
    else if(t.reversesTransactionId)distinct=false;
    references.add(key);
  }
  return Boolean(summarizePaymentPerformance(l.contract,l.state,l.transactions).timing&&entries.every(t=>t.accountId===accountId&&t.organizationId===org&&t.contractId===l.contract.id)&&distinct&&l.schedules.length===1&&l.schedules[0].version===1&&l.schedules[0].isCurrent&&l.schedules[0].organizationId===org&&l.schedules[0].installments.length===l.contract.numberOfPayments&&l.schedules[0].installments.every(i=>i.amountCents>0)&&l.schedules[0].installments.reduce((sum,i)=>sum+i.amountCents,0)===l.contract.totalOfPaymentsCents);
}
export async function getPerformanceScheduleTotals(actor:AuthenticatedUser|null,raw:Record<string,unknown>){
  const range=rangeFor(raw);
  return prisma.$transaction(async db=>{
    const access=await collectionsAccess(actor,"VIEW_DASHBOARD",db),org=access.organizationId;
    const visible=await visibilityWhere(access,db);
    const collector=access.role==="ADMIN"&&typeof raw.collector==="string"&&raw.collector?raw.collector.slice(0,120):null;
    const routine=routineAccounts(org,{AND:[visible,...(collector?[{assignedCollectorUserId:collector}]:[])]});
    const where:Prisma.ServicingContractWhereInput={organizationId:org,account:routine,source:"DEAL",status:"ACTIVE",contractDate:{lte:dateOnly(range.to)}};
    const [candidateCount,scopeCount,settings]=await Promise.all([db.servicingContract.count({where}),db.collectionAccount.count({where:routine}),loadCollectionsSettings(org,db)]);
    if(candidateCount>500)throw new CollectionsError("Choose a collector to review verified schedules for up to 500 accounts.");
    const contracts=await db.servicingContract.findMany({where,include:{schedules:{take:2,orderBy:{version:"asc"},include:{installments:{take:1041,orderBy:{number:"asc"}}}},transactions:{take:5001,where:{effectiveDate:{lte:dateOnly(range.to)}},orderBy:[{effectiveDate:"asc"},{postedAt:"asc"},{id:"asc"}]}}});
    const collisions=contracts.length?collidingNativeReferenceIds(await loadNativeReferences(db,org)):new Set<string>();
    let eligible=0,scheduledCents=0,satisfiedCents=0,due=0,onTime=0;
    const verifiedRows:{accountId:string;daysPastDue:number;totalBalanceCents:number;amountDueCents:number}[]=[];
    for(const c of contracts){
      if(c.schedules.length!==1||c.schedules[0].version!==1||c.schedules[0].installments.length>1040||c.transactions.length>5000)continue;
      const state=replayLedger(termsFrom(c),c.schedules[0].installments.map(i=>({number:i.number,dueDate:toYmd(i.dueDate)!,amountCents:i.amountCents,principalCents:i.principalCents??undefined,interestCents:i.interestCents??undefined})),c.transactions.map(t=>({id:t.id,type:t.type,amountCents:t.amountCents,effectiveDate:toYmd(t.effectiveDate)!,postedAt:t.postedAt.toISOString(),reversesTransactionId:t.reversesTransactionId})),range.to,settings.ledger.allocationOrder);
      if(!timingEligible({contract:c,schedules:c.schedules,transactions:c.transactions,state},org,c.accountId,range.to,collisions))continue;
      const t=installmentPerformance(state.installments,range);
      eligible++;due+=t.due;onTime+=t.onTime;scheduledCents+=t.scheduledCents;satisfiedCents+=t.satisfiedCents;
      verifiedRows.push({accountId:c.accountId,daysPastDue:state.daysPastDue,totalBalanceCents:state.totalBalanceCents,amountDueCents:state.pastDueCents});
    }
    return {range,eligible,scopeCount,candidateCount,due,onTime,scheduledCents,satisfiedCents,satisfactionRate:percentage(satisfiedCents,scheduledCents),onTimeRate:percentage(onTime,due),aging:agingSummary(verifiedRows)};
  },readOptions);
}
async function receiptTotals(db: Db, org: string, range: PerformanceRange, visible: Prisma.CollectionAccountWhereInput) {
  const rows: Awaited<ReturnType<typeof loadReceiptRegisterRows>> = [];
  for (const window of receiptWindows(range)) {
    rows.push(...await loadReceiptRegisterRows(db, org, window.from, window.to, visible));
    if (rows.length > MAX_PERIOD_RECEIPTS) throw new CollectionsError("More than 20,000 receipt records. Choose a shorter reporting period.");
  }
  return receiptPerformance(rows);
}
async function engagement(db: Db, org: string, visible: Prisma.CollectionAccountWhereInput, range: PerformanceRange, actorId?: string) {
  const account = { organizationId: org, ...visible };
  const from = eventWindow(range);
  const [contacts, promises, made] = await Promise.all([
    db.collectionContactAttempt.groupBy({ by: ["userId", "outcome"], where: { organizationId: org, account, occurredAt: from, ...(actorId ? { userId: actorId } : {}) }, _count: { _all: true } }),
    db.paymentPromise.groupBy({ by: ["takenByUserId", "status"], where: { organizationId: org, account, source: { not: "IMPORTED_FROM_DMS" }, resolvedAt: from, status: { in: ["KEPT", "PARTIALLY_KEPT", "BROKEN"] }, ...(actorId ? { takenByUserId: actorId } : {}) }, _count: { _all: true } }),
    db.paymentPromise.groupBy({ by: ["takenByUserId"], where: { organizationId: org, account, source: { not: "IMPORTED_FROM_DMS" }, createdAt: from, ...(actorId ? { takenByUserId: actorId } : {}) }, _count: { _all: true } })
  ]);
  type Score = { id: string | null; contacts: number; reached: number; promisesMade: number; kept: number; partial: number; broken: number };
  const scores = new Map<string | null, Score>();
  const score = (id: string | null) => { let s = scores.get(id); if (!s) { s = { id, contacts: 0, reached: 0, promisesMade: 0, kept: 0, partial: 0, broken: 0 }; scores.set(id, s); } return s; };
  for (const c of contacts) { const s = score(c.userId); s.contacts += c._count._all; if (RIGHT_PARTY_OUTCOMES.includes(c.outcome)) s.reached += c._count._all; }
  for (const p of promises) { const s = score(p.takenByUserId); if (p.status === "KEPT") s.kept += p._count._all; else if (p.status === "BROKEN") s.broken += p._count._all; else s.partial += p._count._all; }
  for (const m of made) score(m.takenByUserId).promisesMade += m._count._all;
  const totals = [...scores.values()].reduce((a, s) => ({ contacts: a.contacts + s.contacts, reached: a.reached + s.reached, promisesMade: a.promisesMade + s.promisesMade, kept: a.kept + s.kept, partial: a.partial + s.partial, broken: a.broken + s.broken }), { contacts: 0, reached: 0, promisesMade: 0, kept: 0, partial: 0, broken: 0 });
  return { scores, totals: { ...totals, contactRate: percentage(totals.reached, totals.contacts), promiseRate: percentage(totals.kept, totals.kept + totals.partial + totals.broken) } };
}

export async function getAccountPerformance(actor: AuthenticatedUser | null, accountId: string, raw: Record<string, unknown>) {
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "VIEW", db);
    const a = await findAccount(db, access, accountId), org = access.organizationId;
    const contract = await db.servicingContract.findFirst({ where: { organizationId: org, accountId }, select: { id: true, contractDate: true } });
    const today=chicagoToday();
    const lifetime=raw.period==="lifetime";
    const start=[toYmd(a.contractDate),toYmd(contract?.contractDate),chicagoToday(a.createdAt)].filter((d):d is string=>Boolean(d)&&d!<=today).sort()[0]??today;
    const range:PerformanceRange=lifetime?{period:"custom",from:start,to:today}:rangeFor(raw);
    const [snapshots, activities, receipts, arrangements] = await Promise.all([
      db.collectionAccountSnapshot.findMany({ where: { ...historicalSource(org), accountId, asOfDate: { lte: dateOnly(range.to) } }, orderBy: [{ asOfDate: "desc" }, { createdAt: "desc" }, { id: "desc" }], take: 400, select: { asOfDate: true, totalBalanceCents: true, amountDueCents: true, daysPastDue: true, paymentDueDate: true, paymentAmountCents: true } }),
      engagement(db, org, { id: accountId }, range),
      loadReceiptRegisterRows(db,org,range.from,range.to,{id:accountId},true).then(receiptPerformance),
      db.extensionRequest.groupBy({by:["type","status"],where:{organizationId:org,accountId,createdAt:eventWindow(range)},_count:{_all:true}})
    ]);
    const unique = [...new Map(snapshots.slice().reverse().map(s => [toYmd(s.asOfDate)!, s])).values()];
    const latest = unique.at(-1);
    const source = latest ? { date: toYmd(latest.asOfDate), balanceCents: latest.totalBalanceCents, amountDueCents: latest.amountDueCents, daysPastDue: latest.daysPastDue, nextDate: toYmd(latest.paymentDueDate), scheduledCents: latest.paymentAmountCents } : null;
    let timing = null, local = null, reason = "No local servicing contract or contract starts after the period.";
    if (contract && toYmd(contract.contractDate)! <= range.to) {
      const l = await loadLedger(db, contract.id, await loadCollectionsSettings(org, db), range.to);
      const entries = l.transactions.filter(t => toYmd(t.effectiveDate)! <= range.to);
      const eligible = timingEligible(l,org,accountId,range.to,collidingNativeReferenceIds(await loadNativeReferences(db,org)));
      if (eligible) {
        timing = installmentPerformance(l.state.installments, range);
        const reversed = new Set(l.state.reversed);
        const periodEntries = entries.filter(t => toYmd(t.effectiveDate)! >= range.from && !reversed.has(t.id) && ["PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT"].includes(t.type));
        const split: Record<string, number> = {};
        for (const t of periodEntries) for (const allocation of l.state.allocations[t.id] ?? []) split[allocation.bucket] = (split[allocation.bucket] ?? 0) + allocation.amountCents;
        local = { financedCents: l.contract.amountFinancedCents, term: l.contract.numberOfPayments, frequency: l.contract.frequency, balanceCents: l.state.totalBalanceCents, daysPastDue:l.state.daysPastDue,
          pastDueCents: l.state.pastDueCents, nextDue: l.state.nextDue, recordedCents: periodEntries.reduce((sum, t) => sum + t.amountCents, 0), split, asOf: range.to };
        reason = "Recorded local schedule replay (not independent settlement or lifetime source verification).";
      } else reason = "Complete traceable original schedule and transaction evidence unavailable; imported or amended records may need review.";
    }
    return { range, lifetime, generatedAt: new Date().toISOString(), source, timing, local, reason, receipts, arrangements:arrangements.map(r=>({type:r.type,status:r.status,count:r._count._all})), engagement: activities.totals,
      originationDate: toYmd(a.contractDate), history: unique.filter(s => toYmd(s.asOfDate)! >= range.from).map(s => ({ date: toYmd(s.asOfDate)!, balanceCents: s.totalBalanceCents, daysPastDue: s.daysPastDue })), historyLimited: snapshots.length === 400 };
  }, readOptions);
}

type Target = { receivedCents: number; promisePercent: number; contactPercent: number };
type TargetRecord = Target & { id: string; from: string; to: string };
function readTarget(row: {id: string; after: unknown} | null): TargetRecord | null {
  const a = row?.after as Partial<TargetRecord> | undefined;
  if (!row || !a || typeof a.from !== "string" || typeof a.to !== "string" || !Number.isSafeInteger(a.receivedCents) || typeof a.promisePercent !== "number" || typeof a.contactPercent !== "number") return null;
  return { id: row.id, from: a.from, to: a.to, receivedCents: a.receivedCents!, promisePercent: a.promisePercent, contactPercent: a.contactPercent };
}
async function targetFor(db: Db, org: string, range: PerformanceRange) {
  return readTarget(await db.collectionAccountEvent.findFirst({ where: { organizationId: org, accountId: null, type: TARGET, AND: [{ after: { path: ["from"], equals: range.from } }, { after: { path: ["to"], equals: range.to } }] }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { id: true, after: true } }));
}
export async function savePerformanceTarget(actor: AuthenticatedUser | null, raw: Record<string, unknown>) {
  const actualRange = rangeFor(raw);
  if (raw.from !== actualRange.from || raw.to !== actualRange.to) throw new CollectionsError("Reporting period changed. Refresh before saving.", 409);
  const range = targetPeriod(actualRange);
  if (!range) throw new CollectionsError("Choose a fixed calendar reporting period for targets.");
  const cents = raw.receivedCents, promise = raw.promisePercent, contact = raw.contactPercent;
  if (typeof cents !== "number" || !Number.isSafeInteger(cents) || cents < 0 || cents > 1000000000000 || typeof promise !== "number" || !Number.isFinite(promise) || promise < 0 || promise > 100 || typeof contact !== "number" || !Number.isFinite(contact) || contact < 0 || contact > 100 || !(raw.previousId === null || typeof raw.previousId === "string")) throw new CollectionsError("Enter valid receipt and percentage targets.");
  const values = { receivedCents: cents, promisePercent: promise, contactPercent: contact };
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "EDIT_SETTINGS", db), org = access.organizationId;
    await db.$queryRaw`SELECT 1::int AS locked FROM (SELECT pg_advisory_xact_lock(hashtext(${"collections-performance-target:" + org}))) AS guard`;
    const prior = await targetFor(db, org, range);
    if (prior && prior.receivedCents === cents && prior.promisePercent === promise && prior.contactPercent === contact) return prior;
    if ((prior?.id ?? null) !== raw.previousId) throw new CollectionsError("Targets changed. Refresh before saving.", 409);
    const event = await recordAccountEvent(db, { organizationId: org, type: TARGET, userId: access.actor.id, reason: "Management reporting target", before: prior ?? undefined, after: { ...values, from: range.from, to: range.to } });
    return { ...values, from: range.from, to: range.to, id: event.id };
  });
}

export async function getPortfolioPerformance(actor: AuthenticatedUser | null, raw: Record<string, unknown>, includeCash = false) {
  const range = rangeFor(raw);
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "VIEW_DASHBOARD", db), org = access.organizationId;
    const visible = await visibilityWhere(access, db), admin = access.role === "ADMIN";
    const collector = admin && typeof raw.collector === "string" && raw.collector ? raw.collector.slice(0, 120) : null;
    const accountScope = { ...visible, ...(collector ? { assignedCollectorUserId: collector } : {}) };
    const open = { organizationId: org, ...accountScope, archivedAt: null, closedStatus: null };
    const routine = routineAccounts(org,accountScope);
    const [assignments, activities, lastImport, snapshots, receipts, targets, runs] = await Promise.all([
      db.collectionAccount.groupBy({ by: ["assignedCollectorUserId"], where: open, _count: { _all: true } }),
      engagement(db, org, accountScope, range, admin ? (collector ?? undefined) : access.actor.id),
      sourceRun(db,org,range),
      db.collectionAccountSnapshot.findMany({ where: { ...historicalSource(org), asOfDate: dayWindow(range), account: routine }, orderBy: [{ asOfDate: "asc" }, { createdAt: "asc" }, { id: "asc" }], take: 30001, select: { accountId: true, importRunId: true, asOfDate: true, daysPastDue: true, totalBalanceCents: true, amountDueCents: true } }),
      includeCash ? receiptTotals(db, org, range, accountScope) : Promise.resolve(null),
      admin && !collector && targetPeriod(range) ? targetFor(db, org, targetPeriod(range)!) : Promise.resolve(null),
      db.collectionsImportRun.findMany({ where: { organizationId: org, profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS", status: "COMMITTED", asOfDate: dayWindow(range) }, orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }], select: { id: true, asOfDate: true } })
    ]);
    const [sourceRows,routineCount]=await Promise.all([
      lastImport?db.collectionAccountSnapshot.findMany({where:sourceScope(org,lastImport.id,routine),take:30001,select:{accountId:true,daysPastDue:true,totalBalanceCents:true,amountDueCents:true,account:{select:{contractDate:true,assignedCollectorUserId:true}}}}):Promise.resolve([]),
      db.collectionAccount.count({where:routine})
    ]);
    if(sourceRows.length>30000)throw new CollectionsError("Portfolio exceeds the reporting limit. Filter by collector before continuing.");
    const aging=agingSummary(sourceRows);
    const cohorts=new Map<string,typeof sourceRows>();
    for(const row of sourceRows){
      const date=toYmd(row.account.contractDate);
      const key=date&&date<=toYmd(lastImport?.asOfDate)!?date.slice(0,4)+" Q"+Math.ceil(Number(date.slice(5,7))/3):"Unknown";
      const group=cohorts.get(key)??[];group.push(row);cohorts.set(key,group);
    }
    const vintage=[...cohorts].sort(([a],[b])=>a.localeCompare(b)).map(([cohort,rows])=>{const agg=agingSummary(rows);return {cohort,count:agg.count,balanceCents:agg.balanceCents,current:agg.bands[0].count,over30:agg.over30,over90:agg.over90};});
    const byCollector=new Map<string|null,typeof sourceRows>();
    for(const row of sourceRows){const id=row.account.assignedCollectorUserId;const group=byCollector.get(id)??[];group.push(row);byCollector.set(id,group);}
    // Compare only the same accounts across two complete, distinct source runs. Never synthesize absent snapshots.
    const byDate = new Map<string, Map<string, typeof snapshots[number]>>();
    const latestRunByDay = new Map<string, string>();
    for (const r of runs) { const date = toYmd(r.asOfDate)!; if (!latestRunByDay.has(date)) latestRunByDay.set(date, r.id); }
    for (const s of snapshots.length <= 30000 ? snapshots : []) { const day = toYmd(s.asOfDate)!; if (latestRunByDay.get(day) !== s.importRunId) continue; const byAccount = byDate.get(day) ?? new Map(); byAccount.set(s.accountId, s); byDate.set(day, byAccount); }
    const days = [...byDate.keys()].sort();
    const trend = days.map(date => { const agg=agingSummary([...byDate.get(date)!.values()]); return {date,accounts:agg.count,delinquent:agg.delinquentCount,balanceCents:agg.balanceCents,current:agg.bands[0].count,over30:agg.over30,over60:agg.over60,over90:agg.over90}; });
    const first = days.length > 1 ? byDate.get(days[0])! : null, last = days.length > 1 ? byDate.get(days.at(-1)!)! : null;
    const movement=agingMovement(first?[...first.values()]:[],last?[...last.values()]:[]);
    const activeAssignment = new Map(assignments.map(a=>[a.assignedCollectorUserId,a._count._all]));
    const staffIds = new Set([...activeAssignment.keys(), ...activities.scores.keys()]);
    const ids = [...staffIds].filter((id): id is string => typeof id === "string" && (admin || id === access.actor.id));
    const names = new Map((await db.user.findMany({ where: { id: { in: ids }, appointmentLocationAccess: { some: { location: { organizationId: org } } } }, select: { id: true, name: true } })).map(u=>[u.id,u.name]));
    const staff = [...staffIds].filter(id=>admin || id===access.actor.id).map(id=>{ const s=activities.scores.get(id),exposure=agingSummary(byCollector.get(id)??[]); return { id, name:id ? names.get(id) ?? "Former staff" : "Unassigned / system", assigned:activeAssignment.get(id)??0, reportedAccounts:exposure.count,reportedBalanceCents:exposure.count?exposure.balanceCents:null,reportedLate:exposure.count?exposure.delinquentCount:null,reportedOver30:exposure.count?exposure.over30:null,contacts:s?.contacts??0, reached:s?.reached??0, made:s?.promisesMade??0, kept:s?.kept??0, partial:s?.partial??0, broken:s?.broken??0, promiseRate:percentage(s?.kept??0,(s?.kept??0)+(s?.partial??0)+(s?.broken??0)), contactRate:percentage(s?.reached??0,s?.contacts??0) }; }).sort((a,b)=>a.name.localeCompare(b.name));
    return { range, targetPeriod: targetPeriod(range), admin, collector, generatedAt: new Date().toISOString(), source: lastImport ? { id:lastImport.id,date:toYmd(lastImport.asOfDate), totalSourceRows:lastImport.totalRows, covered:aging.count, buckets:aging.bands.map(b=>({...b,bucket:b.label})),aging,vintage } : null,
      routineCount, uncovered:Math.max(0,routineCount-aging.count),activeAccounts:assignments.reduce((s,a)=>s+a._count._all,0), trend, trendLimited:snapshots.length>30000, cure:movement, engagement:activities.totals, staff, receipts, targets };
  }, readOptions);
}
