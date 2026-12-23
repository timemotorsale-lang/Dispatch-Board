"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { chicagoToday, formatCents } from "../domain/money-dates";
import { AGING_BANDS, agingBand, PERFORMANCE_PERIODS, type PerformanceRange } from "../domain/performance";
import { withCommandReturn } from "../domain/command-navigation";
import type { getAccountPerformance, getPortfolioPerformance, getPerformanceAgingDetail, getPerformanceScheduleTotals } from "../server/performance-service";
import styles from "./performance.module.css";

type Account = Awaited<ReturnType<typeof getAccountPerformance>>;
type Portfolio = Awaited<ReturnType<typeof getPortfolioPerformance>>;
type Receipts = Account["receipts"];
type Engagement = Account["engagement"];
const names = ["Today","Yesterday","This week","Previous week","Month to date","Previous month","Quarter to date","Year to date","Previous year","Last 30 days","Last 60 days","Last 90 days","Custom dates"];
const pct = (v: number | null) => v === null ? "Not available" : v + "%";
const label = (v: string) => v.replaceAll("_", " ").toLowerCase().replace(/^./, c => c.toUpperCase());
const money = formatCents;
function Metrics({ items }: {items: [string, ReactNode][]}) {
  return <dl className={styles.metrics}>{items.map(([name,value])=><div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>;
}
function Table({ headers, rows }: {headers:string[];rows:ReactNode[][]}) {
  return <div className={styles.tableWrap}><table><thead><tr>{headers.map(h=><th key={h} scope="col">{h}</th>)}</tr></thead><tbody>{rows.length ? rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j}>{v}</td>)}</tr>) : <tr><td colSpan={headers.length}>No matching records.</td></tr>}</tbody></table></div>;
}
function Section({name,children}:{name:string;children:ReactNode}) {return <section className={styles.section}><h3>{name}</h3>{children}</section>;}
const colors=["#268158","#83a843","#bd9a31","#cf7d35","#bd553e","#ad3b36","#95363c","#792f40"];
function AgingPie({title,values,center}:{title:string;values:number[];center:string}){
  const total=values.reduce((sum,v)=>sum+v,0);
  if(total<=0||values.some(v=>!Number.isFinite(v)||v<0))return null;
  let cursor=0;
  const segments=values.map((v,i)=>{const start=cursor;cursor+=v/total*100;return (colors[i]??"#8e939d")+" "+start+"% "+cursor+"%";});
  const description=values.map((v,i)=>(AGING_BANDS[i]?.label??"Unverified days")+": "+(Math.round(v/total*1000)/10)+"%").join(", ");
  return <div className={styles.pieCard}><div className={styles.pie} role="img" aria-label={title+" distribution: "+description} style={{background:"conic-gradient("+segments.join(",")+")"}}><span className={styles.pieCenter}><strong>{center}</strong><small>{title}</small></span></div></div>;
}
function Distribution({counts,total}:{counts:number[];total:number}) {
  return <div className={styles.distribution} aria-label="Distribution">{counts.map((count,i)=><div key={i}><span>{AGING_BANDS[i].label}</span><span className={styles.track}><span style={{width:(total?count/total*100:0)+"%",background:colors[i]}}/></span><strong>{count}</strong></div>)}</div>;
}
function useDetail<T>(query:string|null){
  const [data,setData]=useState<T|null>(null),[error,setError]=useState(""),[loading,setLoading]=useState(false);
  useEffect(()=>{setData(null);setError("");if(!query){setLoading(false);return;}const controller=new AbortController();setLoading(true);
    fetch("/api/collections/performance?"+query,{signal:controller.signal,cache:"no-store"}).then(async r=>{const b=await r.json();if(!r.ok)throw Error(b.error||"Unable to load report.");return b;}).then(b=>{if(!controller.signal.aborted)setData(b);}).catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});return()=>controller.abort();
  },[query]);
  return {data,error,loading};
}
function detailQuery(d:Portfolio,extra:Record<string,string>){return new URLSearchParams({period:d.range.period,from:d.range.from,to:d.range.to,...(d.collector?{collector:d.collector}:{}),...extra}).toString();}
function PortfolioAging({d,expanded,initial}:{d:Portfolio;expanded:boolean;initial:Record<string,string>}){
  const [band,setBand]=useState<string|null>(AGING_BANDS.some(b=>b.key===initial.aging)?initial.aging:null),[page,setPage]=useState(Number.isSafeInteger(Number(initial.page))&&Number(initial.page)>0&&Number(initial.page)<=1000?Number(initial.page):1);
  const detail=useDetail<Awaited<ReturnType<typeof getPerformanceAgingDetail>>>(band&&d.source?detailQuery(d,{report:"aging",aging:band,runId:d.source.id,page:String(page)}):null);
  const a=d.source?.aging;
  const reportHref="/collections/dashboard?"+new URLSearchParams({view:"Portfolio",period:"custom",from:d.range.from,to:d.range.to,...(d.collector?{collector:d.collector}:{}),...(band?{aging:band,page:String(page)}:{})}).toString();
  return <Section name="Imported portfolio position">
    <p className={styles.context}>{d.source?<>Reported {d.source.date} · {d.source.covered} routine accounts.</>:"No committed source snapshot for this period."} {d.uncovered>0&&<>{d.uncovered} currently in-scope accounts absent from this report.</>} Reported due is not verified past due or payoff.</p>
    {a&&<><Metrics items={[["Reported balance",money(a.balanceCents)],["Delinquent accounts",a.delinquentCount],["Delinquency rate",pct(a.delinquencyRate)],["Delinquent balance share",pct(a.delinquentBalanceRate)],["31+ days",a.over30],["61+ days",a.over60],["91+ days",a.over90]]}/>
    <div className={styles.agingVisual}><div className={styles.pies}><AgingPie title="Accounts" values={a.bands.map(b=>b.count)} center={String(a.count)}/>{expanded&&<AgingPie title="Balance" values={a.bands.map(b=>b.balanceCents)} center={new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",notation:"compact",maximumFractionDigits:0}).format(a.balanceCents/100)}/>}</div><div className={styles.agingGrid}>{a.bands.filter(b=>b.key!=="unknown").map((b,i)=><button key={b.key} className={styles.agingTile} style={{borderTopColor:colors[i]}} aria-pressed={band===b.key} onClick={()=>{setBand(band===b.key?null:b.key);setPage(1);}}><span>{b.label}</span><strong>{b.count}</strong><small>{pct(b.percent)}</small><small>{money(b.balanceCents)}</small></button>)}</div></div>
    {band&&<div className={styles.detail}><div className={styles.heading}><h3>{detail.data?.band??"Aging accounts"}</h3><button className={styles.reset} onClick={()=>setBand(null)}>Close list</button></div>{detail.loading&&<p role="status">Loading accounts.</p>}{detail.error&&<p role="alert">{detail.error}</p>}{detail.data&&<><p>{detail.data.count} matching accounts · report {detail.data.date}</p>{detail.data.count!==a.bands.find(b=>b.key===band)?.count&&<p role="status">Current account ownership or status changed since the summary loaded. Refresh the report for updated counts.</p>}<Table headers={["Customer / deal","Stock","Days late","Reported balance","Reported due"]} rows={detail.data.rows.map(r=>[<Link href={withCommandReturn("/collections/accounts/"+encodeURIComponent(r.accountId)+"?view=performance",reportHref)}>{r.account.buyerNameRaw} · {r.account.dealNumber??"—"}</Link>,r.account.stockNumberRaw??"—",r.daysPastDue,money(r.totalBalanceCents),money(r.amountDueCents)])}/><div className={styles.toolbar}><button disabled={page<=1} onClick={()=>setPage(p=>p-1)}>Previous</button><span>Page {page} of {Math.max(1,Math.ceil(detail.data.count/30))}</span><button disabled={page*30>=detail.data.count} onClick={()=>setPage(p=>p+1)}>Next</button></div></>}</div>}
    <details className={styles.disclosure}><summary>Balance and reported due details</summary><Table headers={["Aging","Accounts","Reported balance","Reported due"]} rows={a.bands.map(b=>[b.label,b.count,money(b.balanceCents),money(b.amountDueCents)])}/></details></>}
    {expanded&&<><h3>Portfolio movement</h3><p>First and last distinct reports in this period, matched accounts only. Current assignment and operational scope apply to both reports.</p><Metrics items={[["Comparable accounts",d.cure.comparable],["Initially delinquent",d.cure.delinquent],["Returned to current",d.cure.cured],["Cure rate",pct(d.cure.rate)],["Moved to worse band",d.cure.rolled],["Roll rate",pct(d.cure.rollRate)],["Improved band",d.cure.improved],["New delinquency",d.cure.newlyLate],["New delinquency rate",pct(d.cure.newDelinquencyRate)]]}/>
      {d.trend.length>1&&<div className={styles.trend} aria-label="Reported delinquency trend">{d.trend.slice(-12).map(t=><div key={t.date}><span>{t.date}</span><span className={styles.track}><span style={{width:(t.accounts?t.over30/t.accounts*100:0)+"%",background:colors[3]}}/></span><strong>{t.accounts?Math.round(t.over30/t.accounts*1000)/10+"%":"—"}</strong></div>)}<small>31+ days share · last 12 available source dates</small></div>}<Table headers={["Report date","Accounts","Current","31+ days","61+ days","91+ days","Reported balance"]} rows={d.trend.map(t=>[t.date,t.accounts,t.current,t.over30,t.over60,t.over90,money(t.balanceCents)])}/>{d.trendLimited&&<p>Report exceeds trend limit. Select a shorter period.</p>}
      <h3>Origination cohorts</h3><p>Reported position by known origination quarter; newer accounts have less time to become delinquent. Not an age-normalized vintage comparison.</p><Table headers={["Quarter","Accounts","Current","31+ days","91+ days","Reported balance"]} rows={d.source?.vintage.map(v=>[v.cohort,v.count,v.current,v.over30,v.over90,money(v.balanceCents)])??[]}/>{d.admin&&<Link href="/collections/portfolio">Open portfolio workbench</Link>}</>}
  </Section>;
}
function SchedulePerformance({d}:{d:Portfolio}){
  const [requested,setRequested]=useState(false);
  const report=useDetail<Awaited<ReturnType<typeof getPerformanceScheduleTotals>>>(requested?detailQuery(d,{report:"schedules"}):null);
  const r=report.data;
  return <Section name="Verified schedule performance"><p>Original, traceable local schedules only; this is not independent payment settlement verification. Amount satisfied includes early payments applied to installments due in this period; it is not cash received in this period.</p>
    {!requested&&<div className={styles.toolbar}><button onClick={()=>setRequested(true)}>Calculate verified schedules</button></div>}
    {report.loading&&<p role="status">Calculating verified schedules.</p>}{report.error&&<p role="alert">{report.error}</p>}
    {r&&<><Metrics items={[["Verified accounts",r.eligible+" / "+r.scopeCount],["Scheduled",r.eligible?money(r.scheduledCents):"Not available"],["Satisfied",r.eligible?money(r.satisfiedCents):"Not available"],["Schedule satisfaction",pct(r.satisfactionRate)],["On-time installments",pct(r.onTimeRate)]]}/>{r.eligible>0?<Table headers={["Verified aging","Accounts","Local balance","Local past due"]} rows={r.aging.bands.map(b=>[b.label,b.count,money(b.balanceCents),money(b.amountDueCents)])}/>:<p>No accounts with sufficient history to calculate verified timing.</p>}</>}
  </Section>;
}
function RangeFilter({onApply,initial={}}:{onApply:(query:string)=>void;initial?:Record<string,string>}) {
  const [period,setPeriod]=useState(PERFORMANCE_PERIODS.some(p=>p===initial.period)?initial.period:"month"), [from,setFrom]=useState(initial.from??chicagoToday().slice(0,7)+"-01"), [to,setTo]=useState(initial.to??chicagoToday());
  const submit=(e:FormEvent)=>{e.preventDefault();onApply(new URLSearchParams(period==="custom"?{period,from,to}:{period}).toString());};
  return <form className={styles.toolbar} onSubmit={submit}><label>Period<select aria-label="Reporting period" value={period} onChange={e=>setPeriod(e.target.value)}>{PERFORMANCE_PERIODS.map((p,i)=><option value={p} key={p}>{names[i]}</option>)}</select></label>{period==="custom"&&<><label>From<input type="date" required value={from} max={to} onChange={e=>setFrom(e.target.value)}/></label><label>Through<input type="date" required value={to} min={from} max={chicagoToday()} onChange={e=>setTo(e.target.value)}/></label></>}<button type="submit">Apply</button></form>;
}
function usePerformance<T>(url:string,initial:Record<string,string>={}) {
  const [query,setQuery]=useState(new URLSearchParams({period:initial.period??"month",...(initial.from?{from:initial.from}:{}),...(initial.to?{to:initial.to}:{})}).toString()), [collector,setCollector]=useState(initial.collector??""), [data,setData]=useState<T|null>(null), [error,setError]=useState(""), [loading,setLoading]=useState(true), [refresh,setRefresh]=useState(0);
  useEffect(()=>{const controller=new AbortController();setLoading(true);setError("");setData(null);
    fetch(url+"?"+query+(collector?"&collector="+encodeURIComponent(collector):""),{signal:controller.signal,cache:"no-store"}).then(async r=>{const body=await r.json();if(!r.ok)throw new Error(body.error||"Unable to load performance.");return body;}).then(body=>{if(!controller.signal.aborted)setData(body);}).catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});return ()=>controller.abort();
  },[url,query,refresh,collector]);
  return {data,error,loading,setQuery,collector,setCollector,reload:()=>setRefresh(n=>n+1)};
}
function Status({loading,error,reload}:{loading:boolean;error:string;reload:()=>void}) {
  return loading?<p role="status">Loading performance…</p>:error?<p role="alert">{error} <button onClick={reload}>Retry</button></p>:null;
}
function Context({range,generatedAt}:{range:PerformanceRange;generatedAt:string}) {
  return <p className={styles.context}>{range.from} – {range.to} · Central time · Updated {new Date(generatedAt).toLocaleString("en-US",{timeZone:"America/Chicago"})}</p>;
}
function csv(rows:(string|number|null)[][],name:string) {
  const cell=(v:string|number|null)=>{let s=String(v??"");if(typeof v==="string"&&/^[\s]*[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
  const url=URL.createObjectURL(new Blob([rows.map(r=>r.map(cell).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"}));
  const a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function receiptRows(r:Receipts):(string|number)[][] {return [["Receipt date","Gross received (cents)","Currently applied (cents)"],...r.daily.map(x=>[x.date,x.receivedCents,x.appliedCents])];}
function Cash({r}:{r:Receipts}) {return <>
  <Section name="Receipt performance"><Metrics items={[["Gross received",money(r.receivedCents)],["Applied",money(r.appliedCents)],["Pending application",money(r.pendingCents)],["Reversed application",money(r.reversedCents)],["Application review",money(r.reviewCents)],["Receipts",r.receivedCount],["Reported only",r.reportedCount],["Voided",r.voidCount],["Review records",r.reviewCount]]}/><p className={styles.context}>Receipt-date cohort; application status is current, not historical settlement. Applied amounts are included in gross received. Reported-only and voided funds are excluded.</p></Section>
  <Section name="Payment methods"><Table headers={["Method","Receipts","Received"]} rows={r.tenders.map(t=>[label(t.tender),t.count,money(t.cents)])}/></Section>
  <Section name="Daily receipts"><Table headers={["Date","Gross received","Currently applied"]} rows={r.daily.map(t=>[t.date,money(t.receivedCents),money(t.appliedCents)])}/></Section>
</>;}
function EngagementMetrics({e}:{e:Engagement}) {return <Metrics items={[["Contacts",e.contacts],["Right-party contacts",e.reached],["Contact rate",pct(e.contactRate)],["Promises created",e.promisesMade],["Kept",e.kept],["Partial",e.partial],["Broken",e.broken],["Kept among resolved",pct(e.promiseRate)]]}/>;}
export function AccountPerformancePanel({accountId}:{accountId:string}) {
  const s=usePerformance<Account>("/api/collections/accounts/"+encodeURIComponent(accountId)+"/performance"),d=s.data;
  return <div className={styles.workspace}><div className={styles.heading}><h2>Account performance</h2><RangeFilter onApply={s.setQuery}/></div><Status {...s}/>{d&&<>
    <Context {...d}/><div className={styles.toolbar}><button onClick={()=>csv([["Period",d.range.from,d.range.to],["Metric","Value"],["Local timing available",d.timing?"Yes":"No"],["On-time rate (%)",d.timing?.onTimePercent??null],["Scheduled cents",d.timing?.scheduledCents??null],["Satisfied cents",d.timing?.satisfiedCents??null],["Longest days late",d.timing?.longestDaysLate??null],["Overdue unpaid",d.timing?.overdueUnpaid??null],["Consecutive on-time",d.timing?.consecutiveOnTime??null],...AGING_BANDS.map(b=>[b.label,d.timing?.distribution[b.key]??null]),["Imported balance cents",d.source?.balanceCents??null],["Imported as of",d.source?.date??null],["Gross received cents",d.receipts.receivedCents],["Currently applied cents",d.receipts.appliedCents],[],...receiptRows(d.receipts)],"account-performance.csv")}>Export CSV</button><button onClick={()=>window.print()}>Print / save PDF</button></div>
    <Section name="Payment performance">{d.timing?<Metrics items={[["Installments due",d.timing.due],["On time",d.timing.onTime],["Late",d.timing.late],["Unpaid at period end",d.timing.unpaid],["Partially paid (subset)",d.timing.partial],["On-time rate (all due incl. period-end)",pct(d.timing.onTimePercent)],["Scheduled",money(d.timing.scheduledCents)],["Satisfied",money(d.timing.satisfiedCents)],["Schedule satisfaction",pct(d.timing.satisfactionPercent)],["Average days late (paid)",d.timing.averageDaysLate??"Not available"],["Longest days late (incl. unpaid)",d.timing.due?d.timing.longestDaysLate:"Not available"],["Consecutive on-time (period)",d.timing.consecutiveOnTime],["Overdue unpaid",d.timing.overdueUnpaid],["Period-end due, unpaid",d.timing.dueTodayUnpaid]]}/>:<p>Payment timing not verified.</p>}{d.timing&&<><h3>Completed installment timing</h3><div className={styles.agingVisual}><AgingPie title="Completed" values={AGING_BANDS.map(b=>d.timing!.distribution[b.key])} center={String(d.timing.onTime+d.timing.late)}/><Distribution counts={AGING_BANDS.map(b=>d.timing!.distribution[b.key])} total={d.timing.onTime+d.timing.late}/></div></>}<p className={styles.context}>{d.reason}</p>{d.local&&<><Metrics items={[["Original financed",money(d.local.financedCents)],["Local days past due",d.local.daysPastDue],["Local balance",money(d.local.balanceCents)],["Local past due",money(d.local.pastDueCents)],["Recorded local payments",money(d.local.recordedCents)]]}/><Table headers={["Local allocation","Amount"]} rows={Object.entries(d.local.split).map(([k,v])=>[label(k),money(v)])}/></>}</Section>
    <Section name="Reported account position"><Metrics items={[["Origination",d.originationDate??"Not on file"],["Source date",d.source?.date??"Not available"],["Reported balance",money(d.source?.balanceCents)],["Reported due",money(d.source?.amountDueCents)],["Reported days late",d.source?.daysPastDue??"Not available"],["Reported aging",d.source?AGING_BANDS.find(b=>b.key===agingBand(d.source!.daysPastDue))?.label??"Not available":"Not available"],["Reported next due",d.source?.nextDate??"Not available"]]}/><p className={styles.context}>Imported balances are not payoff amounts.</p><Table headers={["Source date","Reported balance","Reported days late"]} rows={d.history.map(t=>[t.date,money(t.balanceCents),t.daysPastDue])}/>{d.historyLimited&&<p>Source history limit reached; older records may be missing.</p>}</Section>
    <Section name="Collection activity"><EngagementMetrics e={d.engagement}/></Section><Cash r={d.receipts}/>
  </>}</div>;
}

function Targets({d,reload}:{d:Portfolio;reload:()=>void}) {
  const [error,setError]=useState(""),[saving,setSaving]=useState(false);
  const t=d.targets;
  const save=async(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();const f=new FormData(e.currentTarget);setSaving(true);setError("");try{const r=await fetch("/api/collections/performance",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({period:d.range.period,from:d.range.from,to:d.range.to,previousId:t?.id??null,receivedCents:Math.round(Number(f.get("cash"))*100),promisePercent:Number(f.get("promises")),contactPercent:Number(f.get("contacts"))})});if(!r.ok)throw Error((await r.json()).error);reload();}catch(err){setError(err instanceof Error?err.message:"Unable to save targets.");}finally{setSaving(false);}};
  if(!d.targetPeriod)return <Section name="Management targets"><p>Select a calendar or fixed custom period to view or set department targets.</p></Section>;
  return <Section name="Management targets"><p className={styles.context}>Goal interval: {d.targetPeriod.from} – {d.targetPeriod.to}. Actuals through {d.range.to}.</p><form className={styles.toolbar} onSubmit={save}><label>Gross receipts ($)<input name="cash" type="number" min="0" step=".01" required defaultValue={t?t.receivedCents/100:""}/></label><label>Kept promises (%)<input name="promises" type="number" min="0" max="100" step=".1" required defaultValue={t?.promisePercent??""}/></label><label>Right-party contact (%)<input name="contacts" type="number" min="0" max="100" step=".1" required defaultValue={t?.contactPercent??""}/></label><button disabled={saving}>Save targets</button></form>{error&&<p role="alert">{error}</p>}{t&&<Metrics items={[["Receipts vs target",money(d.receipts?.receivedCents)+" / "+money(t.receivedCents)],["Kept vs target",pct(d.engagement.promiseRate)+" / "+pct(t.promisePercent)],["Contact vs target",pct(d.engagement.contactRate)+" / "+pct(t.contactPercent)]]}/>}</Section>;
}
const screens=["Overview","Portfolio","Cash","Staff","Forecast","Risk & exceptions","Reports"] as const;
type Screen=typeof screens[number];
export function PortfolioPerformanceCenter({currentDashboard,initial={}}:{currentDashboard:ReactNode;initial?:Record<string,string>}) {
  const s=usePerformance<Portfolio>("/api/collections/performance",initial),d=s.data,[screen,setScreen]=useState<Screen>(initial.view==="Portfolio"?"Portfolio":"Overview"),[returnContext,setReturnContext]=useState(initial);
  return <div className={styles.workspace}><nav aria-label="Performance workspaces" className={styles.tabs}>{screens.map(v=><button key={v} aria-pressed={screen===v} onClick={()=>setScreen(v)}>{v}</button>)}</nav>
    <div className={styles.heading}><RangeFilter initial={initial} onApply={q=>{setReturnContext({});s.setQuery(q);}}/>{s.collector&&<button className={styles.reset} onClick={()=>{setReturnContext({});s.setCollector("");}}>Clear collector filter</button>}{d&&<Context {...d}/>}</div><Status {...s}/>
    {d&&<>
    {screen==="Overview"&&<><Metrics items={[["Open accounts",d.activeAccounts],["Gross received",money(d.receipts?.receivedCents)],["Currently applied",money(d.receipts?.appliedCents)],["Pending application",money(d.receipts?.pendingCents)],["Kept promises",pct(d.engagement.promiseRate)],["Right-party contact",pct(d.engagement.contactRate)]]}/>{d.admin&&!d.collector&&<Targets d={d} reload={s.reload}/>}</>}
    {(screen==="Overview"||screen==="Portfolio")&&<PortfolioAging key={d.source?.id+"/"+d.range.from+"/"+d.range.to+"/"+d.collector} d={d} expanded={screen==="Portfolio"} initial={returnContext}/>}
    {screen==="Cash"&&d.receipts&&<><SchedulePerformance key={d.range.from+"/"+d.range.to+"/"+d.collector} d={d}/><Cash r={d.receipts}/><div className={styles.links}><Link href="/collections/payments">Payment register</Link>{d.admin&&<><Link href="/collections/daily-close">Daily close</Link><Link href="/collections/settlement">Settlement</Link></>}</div></>}
    {screen==="Staff"&&<Section name={d.admin?"Staff activity":"My activity"}><p className={styles.context}>Select a staff name to filter by current account ownership and staff activity. Current assignments; period contacts attributed to the person recording them and promises to the person taking them. Imported promises are excluded. Reported exposure uses the selected source date and current ownership, not historical assignments or cash collection credit.</p><Table headers={["Staff","Assigned now","Reported accounts","Reported balance","Reported late","31+ days","Contacts","Reached","Contact rate","Promises made","Kept","Partial","Broken","Kept rate"]} rows={d.staff.map(t=>[d.admin&&t.id?<button className={styles.reset} onClick={()=>{setReturnContext({});s.setCollector(t.id!);}}>{t.name}</button>:t.name,t.assigned,t.reportedAccounts,money(t.reportedBalanceCents),t.reportedLate??"—",t.reportedOver30??"—",t.contacts,t.reached,pct(t.contactRate),t.made,t.kept,t.partial,t.broken,pct(t.promiseRate)])}/>{d.admin&&<Link href="/collections/assignment-history">Assignment history</Link>}</Section>}
    {screen==="Forecast"&&<Section name="Scheduled payment forecast"><p>Review expected amounts from the existing servicing forecast, with its evidence and coverage limits.</p><Link href="/collections/forecast">Open payment forecast</Link></Section>}
    {screen==="Risk & exceptions"&&<Section name="Current risk and exceptions"><p className={styles.context}>This workspace reflects current operations, independent of the period selected above.</p>{currentDashboard}<div className={styles.links}><Link href="/collections/queue">Work queue</Link><Link href="/collections/servicing">Servicing activation</Link><Link href="/collections/reconciliation">Reconciliation</Link></div></Section>}
    {screen==="Reports"&&<Section name="Export selected period"><div className={styles.links}><button onClick={()=>csv([["Period",d.range.from,d.range.to],["Source date",d.source?.date??null],["Bucket","Accounts","Reported balance (cents)","Reported due (cents)"],...(d.source?.buckets.map(b=>[b.bucket,b.count,b.balanceCents,b.amountDueCents])??[]),[],["Movement metric","Value"],["Comparable",d.cure.comparable],["Cured",d.cure.cured],["Cure rate (%)",d.cure.rate],["Roll rate (%)",d.cure.rollRate],["New delinquency",d.cure.newlyLate],[],["Report date","Accounts","Current","31+","61+","91+","Reported balance (cents)"],...d.trend.map(t=>[t.date,t.accounts,t.current,t.over30,t.over60,t.over90,t.balanceCents]),[],["Origination quarter","Accounts","Current","31+","91+","Reported balance (cents)"],...(d.source?.vintage.map(v=>[v.cohort,v.count,v.current,v.over30,v.over90,v.balanceCents])??[])],"portfolio-performance.csv")}>Portfolio CSV</button>{d.receipts&&<button onClick={()=>csv([["Period",d.range.from,d.range.to],...receiptRows(d.receipts!)],"receipt-performance.csv")}>Receipts CSV</button>}<button onClick={()=>csv([["Period",d.range.from,d.range.to],["Staff","Assigned now","Reported accounts","Reported balance (cents)","Reported late","31+ days","Contacts","Reached","Promises made","Kept","Partial","Broken"],...d.staff.map(t=>[t.name,t.assigned,t.reportedAccounts,t.reportedBalanceCents,t.reportedLate,t.reportedOver30,t.contacts,t.reached,t.made,t.kept,t.partial,t.broken])],"staff-performance.csv")}>Staff CSV</button><button onClick={()=>window.print()}>Print / save PDF</button></div></Section>}
    </>}
  </div>;
}
