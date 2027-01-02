"use client";
import { useId } from "react";
import { sourceForm, type AcquisitionSourceDetails, type AcquisitionSourceKind, type SourceField } from "@/lib/acquisition-source-details";
import styles from "./acquisition-source-panel.module.css";
export function AcquisitionSourcePanel({source,value,onChange,disabled=false}:{source:string;value?:AcquisitionSourceDetails;onChange:(value:AcquisitionSourceDetails)=>void;disabled?:boolean}) {
 const id=useId(), form=sourceForm(source);
 if(!form) return null;
 const fields=value?.source===source?value.fields:{};
 const renderField=(field:SourceField,label=field.label)=><label key={field.key} htmlFor={id+field.key} className={field.multiline?styles.wide:undefined}>{label}{field.required?" *":""}{field.multiline?<textarea id={id+field.key} disabled={disabled} value={fields[field.key]||""} maxLength={1000} rows={3} onChange={event=>onChange({source:source as AcquisitionSourceKind,fields:{...fields,[field.key]:event.target.value}})}/>:<input id={id+field.key} disabled={disabled} value={fields[field.key]||""} type={field.date?"date":"text"} maxLength={1000} onChange={event=>onChange({source:source as AcquisitionSourceKind,fields:{...fields,[field.key]:event.target.value}})}/>}</label>;
 if(source==="AUCTION") {
  const name=form.fields.find(field=>field.key==="auctionName")!;
  const extras=form.fields.filter(field=>field.key!=="auctionName");
  const entered=extras.filter(field=>fields[field.key]?.trim()).length;
  return <section key={source} aria-label={form.title} className={styles.auctionPanel}>
   <div className={styles.primary}>{renderField(name,"Auction name")}</div>
   <details className={styles.panel}>
    <summary>Additional auction details {entered>0 && <span>{entered} entered</span>}</summary>
    <div className={styles.content}><div className={styles.grid}>{extras.map(field=>renderField(field))}</div></div>
   </details>
  </section>;
 }
 return <details key={source} open className={styles.panel}>
  <summary>{form.title} <span>{Object.values(fields).filter(Boolean).length} entered</span></summary>
  <div className={styles.content}>
   {source==="CONSIGNMENT" && <p>Record the signed agreement before adding stock. <a href="https://www.revisor.mn.gov/rules/7400.5300/" target="_blank" rel="noreferrer">MN Rule 7400.5300</a>. Do not record the owner&apos;s proceeds as purchase cost.</p>}
   {source==="DIRECT_PURCHASE" && <p>Prefills the inventory bill of sale review draft. <a href="https://www.revisor.mn.gov/rules/7400.5100/" target="_blank" rel="noreferrer">MN purchase records</a>.</p>}
   <div className={styles.grid}>{form.fields.map(field=>renderField(field))}</div>
   {source==="CONSIGNMENT" && <small>Retain agreement, give each owner a copy, record sale or signed return at disposition. Draft data is not a signature or approval.</small>}
  </div>
 </details>;
}
