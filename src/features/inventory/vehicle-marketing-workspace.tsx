"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ClipboardCopy, ExternalLink, RefreshCw } from "lucide-react";
import { MARKETING_CHANNELS, MARKETING_PROMOTIONS, isFreeMarketingChannel, type MarketingChannelId } from "@/lib/inventory-marketing-catalog";
import type { SalesMediaModel } from "@/server/vehicle-360/sales-media-domain";
import styles from "./vehicle-marketing-workspace.module.css";

type Observation = "NOT_RECORDED" | "PUBLISHED" | "REMOVED" | "REJECTED";
type ChannelState = { selected:boolean; observedState:Observation; observedAt:string|null; url:string|null };
type FeedState = { state:"IN_FEED"|"READY_FOR_REVIEW"|"EXCLUDED"|"NOT_VERIFIED"; reasons:string[] };
type Model = {
  inventoryUnitId:string; version:number; canEdit:boolean; description:string; promotion:string|null;
  channels:Record<MarketingChannelId,ChannelState>;
  approval:{description:string|null;priceCents:number|null;photoCount:number;channels:string[];frontlineReady:boolean};
  readiness:{canPublish:boolean;blockers:string[]}; feeds:Record<"website"|"partner",FeedState>;
  updatedAt:string|null; daysInStock?:number|null;
  history?:{at:string;action:string;actorName?:string}[];
};
type Draft = {description:string; promotion:string; channels:MarketingChannelId[]};
type Props = {vehicleId:string; title:string; color:string; mileage:string|null; stock:string; media:SalesMediaModel|null; active:boolean; canOpenPricing:boolean; onOpenMedia:()=>void; onOpenPricing:()=>void; onDirtyChange:(dirty:boolean)=>void};
const defaultDraft:Draft={description:"",promotion:"",channels:[]};
const sectionNames=["Publishing","Listing content","Performance","History"] as const;
const date=(value:string|null)=>value?new Intl.DateTimeFormat("en-US",{dateStyle:"medium",timeStyle:"short",timeZone:"America/Chicago"}).format(new Date(value)):"—";
const money=(value:number|null)=>value===null?"Not approved":new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(value/100);
function fromModel(model:Model):Draft { return {description:model.description||"",promotion:model.promotion||"",channels:MARKETING_CHANNELS.filter(channel=>model.channels[channel.id]?.selected).map(channel=>channel.id)}; }
function isFeed(id:MarketingChannelId):id is "website"|"partner" { return id==="website"||id==="partner"; }
function channelStatus(channel:ChannelState|undefined,feed:FeedState|undefined,selected:boolean,ready:boolean) {
  if(feed) return feed.state==="IN_FEED"?"In released feed":feed.state==="READY_FOR_REVIEW"?"Ready for feed review":feed.state==="EXCLUDED"?"Excluded from feed":"Feed not verified";
  if(channel?.observedState==="PUBLISHED") return !selected||!ready?"Removal review • staff reported":"Published • staff reported";
  if(channel?.observedState==="REMOVED") return "Removed • staff reported";
  if(channel?.observedState==="REJECTED") return "Rejected • staff reported";
  return selected?"Planned • not verified":"Not selected";
}
function copyText(text:string) { return navigator.clipboard.writeText(text); }

export function VehicleMarketingWorkspace({vehicleId,title,color,mileage,stock,media,active,canOpenPricing,onOpenMedia,onOpenPricing,onDirtyChange}:Props) {
  const[model,setModel]=useState<Model|null>(null),[draft,setDraft]=useState<Draft>(defaultDraft);
  const[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const[view,setView]=useState<typeof sectionNames[number]>("Publishing");
  const[filter,setFilter]=useState<"free"|"selected"|"all">("free");
  const[report,setReport]=useState<{channel:MarketingChannelId;state:"PUBLISHED"|"REMOVED"|"REJECTED";url:string}|null>(null);
  const[preview,setPreview]=useState(false);
  const [hasLoaded, setHasLoaded]=useState(false);
  const [validating,setValidating]=useState(true);
  const draftDirtyRef=useRef(false);
  const endpoint=`/api/vehicles/${encodeURIComponent(vehicleId)}/marketing`;
  async function readResponse(response:Response):Promise<Model> {const body=await response.json();if(!response.ok)throw new Error(body.error||"Marketing information is unavailable.");return body as Model;}
  function adopt(next:Model) {setModel(next);setDraft(fromModel(next));draftDirtyRef.current=false;onDirtyChange(false);}
  useEffect(()=>{
    if(!active)return;
    const controller=new AbortController();
    void Promise.resolve().then(()=>{if(controller.signal.aborted)throw new Error("Canceled");setValidating(true);setError("");return fetch(endpoint,{cache:"no-store",signal:controller.signal});}).then(readResponse).then(next=>{
      if(!controller.signal.aborted){if(!draftDirtyRef.current){setModel(next);setDraft(fromModel(next));setReport(null);}setHasLoaded(true);setValidating(false);}
    }).catch(err=>{if(!controller.signal.aborted){setError(err instanceof Error?err.message:"Unable to open marketing.");setHasLoaded(true);setValidating(true);}});
    return()=>controller.abort();
  },[active,endpoint]);
  const dirty=!!model&&JSON.stringify(draft)!==JSON.stringify(fromModel(model));
  function edit(next:Draft){const normalized={...next,channels:MARKETING_CHANNELS.filter(channel=>next.channels.includes(channel.id)).map(channel=>channel.id)};setDraft(normalized);draftDirtyRef.current=!!model&&JSON.stringify(normalized)!==JSON.stringify(fromModel(model));onDirtyChange(draftDirtyRef.current);}
  async function refresh(){if(draftDirtyRef.current&&!window.confirm("Discard unsaved marketing changes and refresh?"))return;setBusy(true);setError("");setNotice("");try{adopt(await readResponse(await fetch(endpoint,{cache:"no-store"})));setHasLoaded(true);setReport(null);setValidating(false);}catch(err){setValidating(true);setError(err instanceof Error?err.message:"Unable to refresh marketing.");}finally{setBusy(false);}}
  async function submit(payload:object){if(!model)return;setBusy(true);setError("");setNotice("");try{adopt(await readResponse(await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({inventoryUnitId:model.inventoryUnitId,expectedVersion:model.version,...payload})})));setReport(null);setNotice("Saved to this inventory unit.");}catch(err){setError(err instanceof Error?err.message:"Unable to save. Your changes are retained.");}finally{setBusy(false);}}
  const photoCount=media?.items.filter(item=>item.contentType.startsWith("image/")&&item.href).length??0;
  const videoCount=media?.items.filter(item=>item.contentType.startsWith("video/")&&item.href).length??0;
  const releaseHref=`/vehicles/${encodeURIComponent(vehicleId)}/inventory-planning?view=lifecycle`;
  const feedHref="/vehicles/import-export?mode=publish";
  const selected=model?MARKETING_CHANNELS.filter(channel=>model.channels[channel.id]?.selected).length:0;
  const reported=model?MARKETING_CHANNELS.filter(channel=>model.channels[channel.id]?.observedState==="PUBLISHED").length:0;
  const approvedText=model?.approval.description?.trim()||"";
  const approvedListing=(value:Model)=>value.readiness.canPublish&&value.approval.description?.trim()&&value.approval.priceCents!==null?[value.approval.description.trim(),`Price: ${money(value.approval.priceCents)}`,"Time Motor Sales - Minneapolis. Contact us to confirm availability."].join("\n"):"";
  const approvedCopy=model&&!validating?approvedListing(model):"";
  const approvalCode=(id:MarketingChannelId)=>id==="website"?"WEBSITE":id==="partner"?"PARTNER_FEED":id.replaceAll("-","_").toUpperCase();
  const canReportPublished=(id:MarketingChannelId)=>!!model&&!validating&&model.readiness.canPublish&&model.channels[id]?.selected&&model.approval.channels.includes(approvalCode(id));
  async function copyApproved(){setBusy(true);setError("");try{const latest=await readResponse(await fetch(endpoint,{cache:"no-store"}));if(!draftDirtyRef.current)adopt(latest);const copy=approvedListing(latest);if(!copy)throw new Error("Current release readiness changed. Review the blockers before posting.");await copyText(copy);setNotice("Current approved listing copy copied. Publish manually only on your authorized business account.");}catch(err){setError(err instanceof Error?err.message:"Unable to copy approved listing.");}finally{setBusy(false);}}
  const guardLink=(event:{preventDefault:()=>void})=>{if(draftDirtyRef.current&&!window.confirm("Leave without saving the marketing plan?"))event.preventDefault();};
  const visible=MARKETING_CHANNELS.filter(channel=>filter==="all"||filter==="free"&&(isFreeMarketingChannel(channel)||draft.channels.includes(channel.id)||(!!model?.channels[channel.id]&&model.channels[channel.id].observedState!=="NOT_RECORDED"))||filter==="selected"&&draft.channels.includes(channel.id));
  const suggestion=[title,`Stock: ${stock}.`,color?`Exterior color: ${color}.`:"",mileage?`Recorded mileage: ${mileage}.`:"","Contact Time Motor Sales for more details."].filter(Boolean).join(" ");
  return <div className={styles.marketing}>
    <header className={styles.heading}><div><h2>Marketing &amp; Merchandising</h2><span>Prepare listings, choose destinations and reconcile actual publication.</span></div><div className={styles.actions}><button type="button" disabled={busy} onClick={()=>void refresh()}><RefreshCw size={15}/>Refresh</button>{model?.canEdit&&<button type="button" className={styles.primary} disabled={busy||!dirty||validating} onClick={()=>void submit({action:"save-draft",description:draft.description,promotion:draft.promotion||null,channels:draft.channels})}>Save marketing plan</button>}</div></header>
    {error&&<p className={styles.alert} role="alert">{error}</p>}
    {notice&&<p role="status" className={styles.success}><Check size={15}/>{notice}</p>}
    {!model&&<p>{hasLoaded?"No marketing workspace is available for this inventory record.":"Loading marketing workspace…"}</p>}
    {model&&<>
      <div className={styles.stats}><div><span>Sales media</span><strong>{media?photoCount:"—"} photos · {media?videoCount:"—"} videos</strong><button type="button" onClick={onOpenMedia}>Manage media</button></div><div><span>Approved listing price</span><strong>{money(model.approval.priceCents)}</strong>{canOpenPricing&&<button type="button" onClick={onOpenPricing}>Pricing review</button>}</div><div><span>Selected channels</span><strong>{selected}</strong><small>{reported} published (staff reports)</small></div><div><span>Days in inventory</span><strong>{model.daysInStock??"—"}</strong><small>{typeof model.daysInStock==="number"&&model.daysInStock>=30?"Review aging & promotion":"30-day turnover target"}</small></div></div>
      <div className={model.readiness.canPublish&&!validating?styles.success:styles.warning} role="status"><strong>{validating?"Rechecking current release readiness":model.readiness.canPublish?"Release readiness verified":"Preparation / publication review required"}</strong>{model.readiness.blockers.length>0&&<ul>{model.readiness.blockers.map(reason=><li key={reason}>{reason}</li>)}</ul>}<Link href={releaseHref} onNavigate={guardLink}>Open existing release review <ArrowRight size={14}/></Link></div>
      <nav className={styles.tabs} aria-label="Marketing tools">{sectionNames.map(name=><button type="button" key={name} aria-pressed={view===name} onClick={()=>{setView(name);setReport(null);}}>{name}</button>)}</nav>
      {view==="Publishing"&&<>
        <div className={styles.toolbar}><div><strong>Marketing destinations</strong><p>Selection records intent only. No third-party posts are sent.</p></div><label>Show <select value={filter} onChange={event=>setFilter(event.target.value as typeof filter)}><option value="free">Free & selected</option><option value="selected">Selected</option><option value="all">All destinations</option></select></label></div>
        <div className={styles.actions}><button type="button" disabled={!draft.channels.length} onClick={()=>void copyText(draft.channels.map(approvalCode).join(", ")).then(()=>setNotice("Selected destination codes copied. Paste into Listing channels in the existing merchandising review.")).catch(()=>setError("Clipboard is unavailable."))}><ClipboardCopy size={15}/>Copy channels for approval</button></div><div className={styles.table}><table><thead><tr><th scope="col">Select</th><th scope="col">Destination</th><th scope="col">Cost / access</th><th scope="col">Status</th><th scope="col">Last report</th><th scope="col">Action</th></tr></thead><tbody>{visible.map(channel=>{
          const observed=model.channels[channel.id],feed=isFeed(channel.id)?model.feeds[channel.id]:undefined;
          return <tr key={channel.id}><td><input type="checkbox" checked={draft.channels.includes(channel.id)} disabled={!model.canEdit||busy} onChange={event=>edit({...draft,channels:event.target.checked?[...draft.channels,channel.id]:draft.channels.filter(id=>id!==channel.id)})} aria-label={`Select ${channel.label}`}/></td><th scope="row"><strong>{channel.label}</strong><small>{channel.detail}</small>{draft.channels.includes(channel.id)&&!model.approval.channels.includes(approvalCode(channel.id))&&<small>Approval code: {approvalCode(channel.id)}</small>}</th><td>{channel.access}</td><td><span className={styles.state}>{channelStatus(observed,feed,draft.channels.includes(channel.id),model.readiness.canPublish&&!validating)}</span>{feed?.reasons.length?<small>{feed.reasons.join(" · ")}</small>:null}</td><td>{date(observed?.observedAt??null)}{observed?.url&&<small><a href={observed.url} target="_blank" rel="noopener noreferrer">Reported link <ExternalLink size={12}/></a></small>}</td><td>{isFeed(channel.id)?<Link href={feedHref} onNavigate={guardLink}>Feed review <ArrowRight size={14}/></Link>:<>{channel.href&&<a href={channel.href} target="_blank" rel="noopener noreferrer">{channel.mode==="manual"?"Channel help":"Setup / terms"} <ExternalLink size={12}/></a>}{model.canEdit&&(channel.mode==="manual"||channel.mode==="onboarding")&&channel.id!=="wholesale"&&<button type="button" disabled={busy||dirty||validating} onClick={()=>setReport({channel:channel.id,state:canReportPublished(channel.id)?"PUBLISHED":"REMOVED",url:observed?.url??""})}>Record status</button>}</>}</td></tr>;
        })}</tbody></table>{!visible.length&&<p>No selected destinations.</p>}</div>
        {dirty&&<p>Save your marketing plan before recording or changing publication evidence.</p>}
        {report&&<form className={styles.report} onSubmit={event=>{event.preventDefault();void submit({action:"record-observation",channel:report.channel,observedState:report.state,url:report.url||null});}}><h3>Record status — {MARKETING_CHANNELS.find(channel=>channel.id===report.channel)?.label}</h3><p>Staff report only. This does not publish, withdraw or independently verify a listing.</p><label>Observed state<select value={report.state} onChange={event=>setReport({...report,state:event.target.value as typeof report.state})}>{canReportPublished(report.channel)&&<option value="PUBLISHED">Published (link required)</option>}<option value="REMOVED">Removed / withdrawn</option><option value="REJECTED">Rejected / failed</option></select></label><label>Observed listing URL<input type="url" value={report.url} onChange={event=>setReport({...report,url:event.target.value})} required={report.state==="PUBLISHED"} placeholder="https://…"/></label><div className={styles.actions}><button type="submit" className={styles.primary} disabled={busy||dirty||validating||(report.state==="PUBLISHED"&&!canReportPublished(report.channel))}>Save staff report</button><button type="button" onClick={()=>setReport(null)}>Cancel</button></div></form>}
      </>}
      {view==="Listing content"&&<div className={styles.editor}>
        <div><h3>Working listing draft</h3><p>Edit the draft before the existing release review. Approved copy and published feeds remain unchanged.</p><label>Marketing description<textarea rows={6} value={draft.description} maxLength={6000} disabled={!model.canEdit||busy} onChange={event=>edit({...draft,description:event.target.value})}/></label><button type="button" disabled={!model.canEdit||busy} onClick={()=>edit({...draft,description:suggestion})}>Generate draft from vehicle facts</button><label>Proposed promotion<select disabled={!model.canEdit||busy} value={draft.promotion} onChange={event=>edit({...draft,promotion:event.target.value})}><option value="">None</option>{MARKETING_PROMOTIONS.map(promotion=><option key={promotion}>{promotion}</option>)}</select></label><p>Promotions are proposed only. Verify price changes and reconditioning claims before approval.</p><button type="button" disabled={!draft.description.trim()} onClick={()=>void copyText(draft.description).then(()=>setNotice("Working draft copied for internal release review.")).catch(()=>setError("Clipboard is unavailable."))}><ClipboardCopy size={15}/>Copy draft for review</button></div>
        <div><h3>Approved listing</h3><p>{approvedText||"No approved listing description."}</p><p>{model.approval.photoCount} approved photo references · {money(model.approval.priceCents)}</p><button type="button" onClick={()=>setPreview(!preview)}>{preview?"Hide preview":"Preview approved content"}</button>{preview&&<pre>{approvedCopy||approvedText||"No approved content."}</pre>}<button type="button" disabled={!approvedCopy||busy||validating||dirty} onClick={()=>void copyApproved()}><ClipboardCopy size={15}/>Copy approved listing</button><Link href={releaseHref} onNavigate={guardLink}>Review merchandising & approval <ArrowRight size={14}/></Link></div>
      </div>}
      {view==="Performance"&&<section className={styles.insights}><h3>Marketing performance</h3><p>Engagement and channel-specific lead attribution are not connected. Missing metrics are not zero.</p><div className={styles.stats}><div><span>Listing views</span><strong>Not available</strong></div><div><span>Attributed leads</span><strong>Not available</strong></div><div><span>Test drives from marketing</span><strong>Not available</strong></div></div><h3>Next marketing actions</h3><ul>{photoCount<5&&<li>Add actual vehicle photos using Media.</li>}{!draft.description&&<li>Prepare listing content from verified facts.</li>}{!selected&&<li>Select free organic channels and suitable dealer marketplaces.</li>}{!model.readiness.canPublish&&<li>Complete release blockers before external posting.</li>}{typeof model.daysInStock==="number"&&model.daysInStock>=15&&<li>Review pricing, photos and promotions against the 15/30/45/60-day aging checkpoints.</li>}<li>Use CRM and actual channel reports to assess lead quality before buying paid visibility.</li></ul><Link href="/crm-next" onNavigate={guardLink}>Open CRM <ArrowRight size={14}/></Link></section>}
      {view==="History"&&<section><h3>Marketing activity</h3>{model.updatedAt?<p>Latest saved marketing activity: {date(model.updatedAt)}</p>:<p>No marketing activity recorded.</p>}{model.history?.length?<ul>{model.history.map((event,index)=><li key={`${event.at}-${index}`}>{date(event.at)} · {event.action}{event.actorName?` · ${event.actorName}`:""}</li>)}</ul>:null}<p>Publication reports are recorded separately from feed delivery and external acceptance.</p><Link href={feedHref+"&view=history"} onNavigate={guardLink}>Open feed run history <ArrowRight size={14}/></Link></section>}
    </>}
  </div>;
}
