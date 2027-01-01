"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { OUTSIDE_ACCESSORIES, OUTSIDE_PROTECTION_PRODUCTS } from "@/lib/outside-finance-worksheet";
import type { RetailWorkRow } from "./home-model";
import styles from "./products-workspace.module.css";

type Status = "DRAFT" | "ACTIVE" | "INACTIVE";
type Product = {id:string;revision:number;code:string;name:string;category:string;providerId:string|null;pricingMethod:"FIXED"|"QUOTE";priceCents:number|null;costCents:number|null;pathways:string[];fitment:string;taxBasis:string;installationRequired:boolean;terms:string;status:Status};
type Provider = {id:string;revision:number;name:string;category:string;contact:string;reference:string;status:Status};
type CaseKind = "CONTRACT"|"INSTALLATION"|"CANCELLATION";
type WorkCase = {id:string;revision:number;dealId:string;dealNumber?:number;kind:CaseKind;name:string;reference:string;notes:string;status:"FOLLOW_UP"|"RESOLVED"};
type DealOption = {id:string;dealNumber:number;status:string;vehicleReference:string};
type Snapshot = {products:Product[];providers:Provider[];cases:WorkCase[];deals:DealOption[];canManage:boolean;canFollowUp:boolean};
type Editor = {type:"product";record:Product} | {type:"provider";record:Provider} | {type:"case";record:WorkCase};
const tabs = [["catalog","Catalog"],["deals","Deal products"],["contracts","Contracts"],["installations","Installations"],["cancellations","Cancellations"],["providers","Providers"]] as const;
type Tab = typeof tabs[number][0];
const kinds: Partial<Record<Tab,CaseKind>> = {contracts:"CONTRACT",installations:"INSTALLATION",cancellations:"CANCELLATION"};
const categories = ["Accessories / equipment", "Protection / service products"];
export const referenceProducts = [
  ...Object.entries(OUTSIDE_ACCESSORIES).map(([code,name])=>({code,name,category:categories[0]})),
  ...Object.entries(OUTSIDE_PROTECTION_PRODUCTS).map(([code,name])=>({code,name,category:categories[1]})),
];
const pathwayOptions = [["bhph","BHPH"],["outside-finance-one-pay","Outside financing / one-pay"]] as const;
function tabFrom(s?:string):Tab { return tabs.find(([key])=>key===s)?.[0] || "catalog"; }
const match = (q:string,...values:string[])=>values.some(v=>v.toLowerCase().includes(q.trim().toLowerCase()));
const money = (cents:number|null)=>cents===null?"—":(cents/100).toLocaleString("en-US",{style:"currency",currency:"USD"});
export function parseProductPrice(value:string):number|null { if(!value.trim())return null; if(!/^\d+(\.\d{1,2})?$/.test(value.trim()))throw new Error("Enter a nonnegative dollar amount with up to two decimal places."); const result=Math.round(Number(value)*100); if((!Number.isSafeInteger(result)||result>100_000_000))throw new Error("Amount is too large."); return result; }
function newProduct(reference?:typeof referenceProducts[number]):Product { return {id:crypto.randomUUID(),revision:0,code:reference?.code??"",name:reference?.name??"",category:reference?.category??categories[0],providerId:null,pricingMethod:"QUOTE",priceCents:null,costCents:null,pathways:[],fitment:"",taxBasis:"",installationRequired:false,terms:"",status:"DRAFT"}; }
const newProvider=():Provider=>({id:crypto.randomUUID(),revision:0,name:"",category:"",contact:"",reference:"",status:"DRAFT"});
function newCase(kind:CaseKind):WorkCase {return {id:crypto.randomUUID(),revision:0,dealId:"",kind,name:"",reference:"",notes:"",status:"FOLLOW_UP"};}
function message(error:unknown){ return error instanceof Error?error.message:"Request failed. Please retry."; }
async function readSnapshot(number?:string):Promise<Snapshot> {
  const r=await fetch("/api/retail/products"+(number?"?dealNumber="+encodeURIComponent(number):""),{cache:"no-store"});
  if(!r.ok)throw Object.assign(new Error("Products workspace unavailable ("+r.status+"). Retry or check access."),{status:r.status});
  return r.json();
}
function StatusText({status}:{status:string}) {return <span className={status==="ACTIVE"||status==="RESOLVED"?styles.good:styles.muted}>{({ACTIVE:"Active",DRAFT:"Draft",INACTIVE:"Inactive",FOLLOW_UP:"Follow-up",RESOLVED:"Resolved (admin)"} as Record<string,string>)[status]??status}</span>;}
function Empty({children}:{children:React.ReactNode}) {return <p className={styles.empty}>{children}</p>;}


export function ProductsWorkspace({dealRows,store,canSeeStore,incomplete,initialTab}:{dealRows:RetailWorkRow[];store:boolean;canSeeStore:boolean;incomplete?:boolean;initialTab?:string}) {
  const [tab,setTab]=useState<Tab>(()=>tabFrom(initialTab));
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [saving,setSaving]=useState(false);
  const [search,setSearch]=useState("");
  const [category,setCategory]=useState("");
  const [status,setStatus]=useState("");
  const [editor,setEditor]=useState<Editor|null>(null);
  const [dealNumber,setDealNumber]=useState("");
  const [dealMatches,setDealMatches]=useState<DealOption[]>([]);
  const [looking,setLooking]=useState(false);
  function reload() {
    setLoading(true);setError("");
    readSnapshot().then(setSnapshot).catch(e=>{setError(message(e));if(e.status===401||e.status===403){setSnapshot(null);setEditor(null);setDealMatches([]);}}).finally(()=>setLoading(false));
  }
  useEffect(()=>{let alive=true;readSnapshot().then(s=>{if(alive)setSnapshot(s)}).catch(e=>{if(alive)setError(message(e))}).finally(()=>{if(alive)setLoading(false)});return()=>{alive=false}},[]);
  const [lastInitialTab,setLastInitialTab]=useState(initialTab);
  if(lastInitialTab!==initialTab){setLastInitialTab(initialTab);setTab(tabFrom(initialTab));}
  const products=snapshot?.products??[],providers=snapshot?.providers??[],cases=snapshot?.cases??[];
  const manage=!!snapshot?.canManage; const canFollowUp=!!snapshot?.canFollowUp;
  const deals=[...new Map([...(snapshot?.deals??[]),...dealMatches].map(d=>[d.id,d])).values()];
  async function save(e:FormEvent) {
    e.preventDefault();if(!editor||saving)return;
    setSaving(true);setError("");setNotice("");
    try {
      const action=editor.type==="product"?"saveProduct":editor.type==="provider"?"saveProvider":"saveCase";
      const response=await fetch("/api/retail/products",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,record:editor.record})});
      if(!response.ok){if(response.status===401||response.status===403){setSnapshot(null);setEditor(null);setDealMatches([]);}const body=await response.json().catch(()=>null);throw new Error(response.status===409?"Record changed elsewhere. Close the editor, refresh, and reopen it.":(typeof body?.error==="string"?body.error:typeof body?.message==="string"?body.message:"Save rejected ("+response.status+"). Review details and retry."));}
      setEditor(null);setNotice("Record saved.");
      try {setSnapshot(await readSnapshot());} catch(e){setError("Saved, but refresh failed. "+message(e));}
    } catch(e) {setError(message(e));} finally{setSaving(false);}
  }
  async function findDeal() {
    if(!/^\d+$/.test(dealNumber.trim())||Number(dealNumber)<=0||Number(dealNumber)>2_147_483_647){setError("Enter an exact deal number.");return;}
    setLooking(true);setError("");setNotice("");
    try {const found=await readSnapshot(String(Number(dealNumber.trim())));const exact=found.deals.filter(d=>d.dealNumber===Number(dealNumber.trim()));setDealMatches(exact);if(!exact.length)setNotice("No accessible deal matches that number.");}
    catch(e){setError(message(e));if((e as {status?:number})?.status===401||(e as {status?:number})?.status===403){setSnapshot(null);setEditor(null);setDealMatches([]);}} finally{setLooking(false);}
  }
  const visibleProducts=products.filter(p=>match(search,p.name,p.code,p.category)&&(!category||category===p.category)&&(!status||status===p.status));
  const references=referenceProducts.filter(p=>!products.some(r=>r.code.toLowerCase()===p.code.toLowerCase())&&match(search,p.name,p.code,p.category)&&(!category||category===p.category)&&(!status||status==="REFERENCE"));
  const dealList=dealRows.filter(r=>r.productsHref&&match(search,r.title,r.context??"",r.owner??""));
  const visibleCases=cases.filter(c=>c.kind===kinds[tab]&&match(search,c.name,c.reference,String(c.dealNumber??"")));
  const filteredProviders=providers.filter(p=>match(search,p.name,p.category,p.reference));
  const providerName=(id:string|null)=>providers.find(p=>p.id===id)?.name??"—";
  const navigate=(next:Tab)=>{setTab(next);setSearch("");setCategory("");setStatus("");setEditor(null);setNotice("");};
  return <section className={styles.workspace} aria-label="Products and accessories workspace">
    <header className={styles.header}><h2>Products &amp; accessories</h2><button type="button" onClick={reload} disabled={loading||saving}>Refresh</button></header>
    <nav className={styles.tabs} aria-label="Products workspace sections">{tabs.map(([id,label])=><button type="button" key={id} onClick={()=>navigate(id)} aria-current={tab===id?"page":undefined} disabled={saving}>{label}</button>)}</nav>
    {loading&&<p role="status" className={styles.message}>Loading workspace records…</p>}
    {error&&<p role="alert" className={styles.error}>{error}</p>}
    {notice&&<p role="status" className={styles.message}>{notice}</p>}
    <div className={styles.filters}>
      <label>Search <input value={search} onChange={e=>setSearch(e.target.value)} placeholder={tab==="catalog"?"Product name or code":"Search "+(tab==="deals"?"deals":tab)}/></label>
      {tab==="catalog"&&<><label>Category <select value={category} onChange={e=>setCategory(e.target.value)}><option value="">All</option>{[...new Set([...categories,...products.map(p=>p.category)])].map(c=><option key={c}>{c}</option>)}</select></label>
      <label>Status <select value={status} onChange={e=>setStatus(e.target.value)}><option value="">All</option><option value="ACTIVE">Active</option><option value="DRAFT">Draft</option><option value="INACTIVE">Inactive</option><option value="REFERENCE">Reference</option></select></label></>}
      <button type="button" onClick={()=>{setSearch("");setCategory("");setStatus("");}}>Reset</button>
      {manage&&tab==="catalog"&&<button type="button" className={styles.primary} disabled={saving} onClick={()=>setEditor({type:"product",record:newProduct()})}>Add product</button>}
      {manage&&tab==="providers"&&<button type="button" className={styles.primary} disabled={saving} onClick={()=>setEditor({type:"provider",record:newProvider()})}>Add provider</button>}
      {canFollowUp&&kinds[tab]&&<button type="button" className={styles.primary} disabled={saving} onClick={()=>setEditor({type:"case",record:newCase(kinds[tab]!)})}>New follow-up</button>}
      {tab==="deals"&&canSeeStore&&<div className={styles.scope}><Link aria-current={!store?"page":undefined} href="/retail?area=products&productsTab=deals">Mine</Link><Link aria-current={store?"page":undefined} href="/retail?area=products&view=store&productsTab=deals">Store</Link></div>}
    </div>


    {editor&&<form key={editor.record.id} className={styles.editor} onSubmit={save}>
      <h3>{editor.record.revision?"Edit":"New"} {editor.type==="case"?"follow-up":editor.type}</h3>
      {editor.type==="product"&&<ProductFields value={editor.record} providers={providers} onChange={record=>setEditor({type:"product",record})}/>}
      {editor.type==="provider"&&<ProviderFields value={editor.record} onChange={record=>setEditor({type:"provider",record})}/>}
      {editor.type==="case"&&<><div className={styles.filters}><label>Older deal number <input value={dealNumber} onChange={e=>setDealNumber(e.target.value)} inputMode="numeric"/></label><button type="button" disabled={looking||saving} onClick={findDeal}>{looking?"Finding…":"Find deal"}</button></div><CaseFields value={editor.record} deals={deals} onChange={record=>setEditor({type:"case",record})}/></>}
      <div className={styles.actions}><button type="submit" className={styles.primary} disabled={saving}>{saving?"Saving…":"Save"}</button><button type="button" disabled={saving} onClick={()=>{setEditor(null);setError("")}}>Cancel</button></div>
    </form>}
    {tab==="catalog"&&<>
      <p className={styles.hint}>Reference products are planning examples, not available offers. Enter approved items in the deal&apos;s existing terms; catalog prices do not automatically populate deals.</p>
      <div className={styles.table}><table><thead><tr><th>Product / code</th><th>Category</th><th>Provider</th><th>Price</th><th>Status</th><th>Details</th></tr></thead><tbody>
      {visibleProducts.map(p=><tr key={p.id}><td>{p.name}<small className={styles.code}>{p.code}</small></td><td>{p.category}</td><td>{providerName(p.providerId)}</td><td>{p.pricingMethod==="QUOTE"?"Quote":money(p.priceCents)}</td><td><StatusText status={p.status}/></td><td><details><summary>Details</summary><p>Eligible paths: {p.pathways.map(path=>pathwayOptions.find(([key])=>key===path)?.[1]??path).join(", ")||"Not set"}</p><p>Fitment: {p.fitment||"Not set"}</p><p>Tax basis: {p.taxBasis||"Not set"}</p><p>Installation: {p.installationRequired?"Required":"Not required"}</p><p>Terms: {p.terms||"Not set"}</p>{manage&&<><p>Cost: {money(p.costCents)}</p><button type="button" disabled={saving} onClick={()=>setEditor({type:"product",record:p})}>Edit</button></>}</details></td></tr>)}
      {references.map(p=><tr key={p.code}><td>{p.name}<small className={styles.code}>{p.code}</small></td><td>{p.category}</td><td>—</td><td>—</td><td className={styles.muted}>Reference only</td><td>{manage?<button type="button" disabled={saving} onClick={()=>setEditor({type:"product",record:newProduct(p)})}>Configure</button>:"—"}</td></tr>)}
      </tbody></table>{!visibleProducts.length&&!references.length&&<Empty>No products match your filters.</Empty>}</div>
    </>}
    {tab==="deals"&&<>
      <p className={styles.hint}>Select optional products in the authoritative deal terms. BHPH and supported outside-financing pathways only.</p>
      {incomplete&&<p role="status" className={styles.hint}>Some eligible deals may not appear in this worklist. Use the Deals tool to locate another deal.</p>}
      <div className={styles.table}><table><thead><tr><th>Deal</th><th>Owner</th><th>Next action</th><th>Open</th></tr></thead><tbody>{dealList.map(row=><tr key={row.id}><td>{row.title}<small>{row.context}</small></td><td>{row.owner||"—"}</td><td>{row.next||row.action}</td><td><Link href={row.productsHref!}>Open deal products</Link></td></tr>)}</tbody></table>{!dealList.length&&<Empty>No eligible active deals match. <Link href="/crm-next/deals">Find a deal</Link>.</Empty>}</div>
    </>}
    {kinds[tab]&&<>
      <p className={styles.hint}>{tab==="contracts"?"Record contract evidence and references. This does not issue or sign a contract.":tab==="installations"?"Track actual authorized repair, parts, or We Owe evidence. This does not place an order.":"Track requests and confirmed disposition. This does not cancel a contract or issue a refund."}</p>
      <p className={styles.hint}>Follow-ups are limited to your accessible deals.</p><div className={styles.table}><table><thead><tr><th>Deal</th><th>Follow-up</th><th>Evidence / reference</th><th>Status</th><th>Details</th></tr></thead><tbody>{visibleCases.map(c=><tr key={c.id}><td><Link href={"/retail/deals/"+encodeURIComponent(c.dealId)}>#{c.dealNumber??"Open deal"}</Link></td><td>{c.name}</td><td>{c.reference}</td><td><StatusText status={c.status}/></td><td><details><summary>Details</summary><p>{c.notes}</p>{canFollowUp&&<button type="button" disabled={saving} onClick={()=>setEditor({type:"case",record:c})}>Edit</button>}</details></td></tr>)}</tbody></table>{!visibleCases.length&&<Empty>No {tab} follow-ups match.</Empty>}</div>
    </>}
    {tab==="providers"&&<>
      <p className={styles.hint}>Maintain actual approved supplier and administrator records; no live provider connectivity or remittance.</p>
      <div className={styles.table}><table><thead><tr><th>Provider</th><th>Category</th><th>Contact</th><th>Status</th><th>Details</th></tr></thead><tbody>{filteredProviders.map(p=><tr key={p.id}><td>{p.name}</td><td>{p.category}</td><td>{p.contact||"—"}</td><td><StatusText status={p.status}/></td><td><details><summary>Details</summary><p>Approval reference: {p.reference||"Not set"}</p>{manage&&<button type="button" disabled={saving} onClick={()=>setEditor({type:"provider",record:p})}>Edit</button>}</details></td></tr>)}</tbody></table>{!filteredProviders.length&&<Empty>No provider records match.</Empty>}</div>
    </>}
  </section>;
}


function ProductFields({value,providers,onChange}:{value:Product;providers:Provider[];onChange:(p:Product)=>void}) {
  const update=<K extends keyof Product>(k:K,v:Product[K])=>onChange({...value,[k]:v});
  return <div className={styles.fields}>
    <label>Code <input required maxLength={40} pattern="[A-Za-z0-9][A-Za-z0-9_-]*" value={value.code} readOnly={!!value.revision} onChange={e=>update("code",e.target.value)}/></label>
    <label>Name <input required maxLength={120} value={value.name} onChange={e=>update("name",e.target.value)}/></label>
    <label>Category <input required maxLength={80} value={value.category} onChange={e=>update("category",e.target.value)}/></label>
    <label>Provider <select value={value.providerId??""} onChange={e=>update("providerId",e.target.value||null)}><option value="">None / internal</option>{providers.map(p=><option key={p.id} value={p.id}>{p.name} ({p.status.toLowerCase()})</option>)}</select></label>
    <label>Pricing <select value={value.pricingMethod} onChange={e=>onChange({...value,pricingMethod:e.target.value as Product["pricingMethod"],priceCents:e.target.value==="QUOTE"?null:value.priceCents})}><option value="QUOTE">Quote</option><option value="FIXED">Fixed price</option></select></label>
    {value.pricingMethod==="FIXED"&&<label>Price ($) <input key={value.id+"price"} inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,2})?" required={value.status==="ACTIVE"} defaultValue={value.priceCents===null?"":String(value.priceCents/100)} onChange={e=>{try{update("priceCents",parseProductPrice(e.target.value));e.target.setCustomValidity("");}catch(e2){e.target.setCustomValidity(message(e2));}}}/></label>}
    <label>Cost ($) <input key={value.id+"cost"} inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,2})?" defaultValue={value.costCents===null?"":String(value.costCents/100)} onChange={e=>{try{update("costCents",parseProductPrice(e.target.value));e.target.setCustomValidity("");}catch(e2){e.target.setCustomValidity(message(e2));}}}/></label>
    <label>Status <select value={value.status} onChange={e=>update("status",e.target.value as Status)}><option value="DRAFT">Draft</option><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></select></label>
    <fieldset><legend>Eligible pathways</legend>{pathwayOptions.map(([key,label])=><label key={key} className={styles.check}><input type="checkbox" checked={value.pathways.includes(key)} onChange={e=>update("pathways",e.target.checked?[...value.pathways,key]:value.pathways.filter(p=>p!==key))}/>{label}</label>)}</fieldset>
    <label>Fitment / limits <input value={value.fitment} onChange={e=>update("fitment",e.target.value)}/></label>
    <label>Verified tax basis <input required={value.status==="ACTIVE"} value={value.taxBasis} onChange={e=>update("taxBasis",e.target.value)}/></label>
    <label className={styles.check}><input type="checkbox" checked={value.installationRequired} onChange={e=>update("installationRequired",e.target.checked)}/> Installation required</label>
    <label className={styles.wide}>Terms / cancellation / approval reference <textarea required={value.status==="ACTIVE"} value={value.terms} onChange={e=>update("terms",e.target.value)} rows={2}/></label>
  </div>;
}
function ProviderFields({value,onChange}:{value:Provider;onChange:(p:Provider)=>void}) {
  return <div className={styles.fields}>
    <label>Name <input required maxLength={120} value={value.name} onChange={e=>onChange({...value,name:e.target.value})}/></label>
    <label>Category <input required maxLength={80} value={value.category} onChange={e=>onChange({...value,category:e.target.value})}/></label>
    <label>Contact <input value={value.contact} onChange={e=>onChange({...value,contact:e.target.value})}/></label>
    <label>Status <select value={value.status} onChange={e=>onChange({...value,status:e.target.value as Status})}><option value="DRAFT">Draft</option><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></select></label>
    <label className={styles.wide}>Approval / agreement reference <textarea rows={2} required={value.status==="ACTIVE"} value={value.reference} onChange={e=>onChange({...value,reference:e.target.value})}/></label>
  </div>;
}
function CaseFields({value,deals,onChange}:{value:WorkCase;deals:DealOption[];onChange:(p:WorkCase)=>void}) {
  return <div className={styles.fields}>
    <label>Deal <select required disabled={!!value.revision} value={value.dealId} onChange={e=>onChange({...value,dealId:e.target.value})}><option value="">Choose your accessible deal</option>{value.dealId&&!deals.some(d=>d.id===value.dealId)&&<option value={value.dealId}>#{value.dealNumber}</option>}{deals.map(d=><option key={d.id} value={d.id}>#{d.dealNumber} · {d.vehicleReference} · {d.status}</option>)}</select></label>
    <label>Follow-up name <input required maxLength={120} value={value.name} onChange={e=>onChange({...value,name:e.target.value})}/></label>
    <label className={styles.wide}>Authoritative record / evidence reference <input required value={value.reference} onChange={e=>onChange({...value,reference:e.target.value})}/></label>
    <label className={styles.wide}>Notes / confirmed disposition <textarea required rows={3} value={value.notes} onChange={e=>onChange({...value,notes:e.target.value})}/></label>
    <label>Status <select value={value.status} onChange={e=>onChange({...value,status:e.target.value as WorkCase["status"]})}><option value="FOLLOW_UP">Follow-up</option>{!!value.revision&&<option value="RESOLVED">Resolved administratively</option>}</select></label>
  </div>
}
