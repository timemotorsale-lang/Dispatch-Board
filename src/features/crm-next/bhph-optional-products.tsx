"use client";
import { useEffect, useRef, useState } from "react";
import type { BhphFinancingFacts } from "@/lib/bhph-financing";
import { ACCESSORY_QUOTE_LIMIT, accessoryQuoteSelection, accessoryQuoteTotal, readAccessoryQuote, type AccessoryQuoteLine } from "@/lib/accessory-quote";
import { cashMoney } from "@/lib/cash-retail-sale";
import { useDealDraftState } from "./deal-draft-workspace";
import styles from "./crm-next-shell.module.css";

export function BhphOptionalProducts({ facts, onChange, onAcceptQuote, focus = false }: { facts: BhphFinancingFacts; onChange: (key: keyof BhphFinancingFacts, value: string) => void; onAcceptQuote: (selection: ReturnType<typeof accessoryQuoteSelection>) => void; focus?: boolean }) {
  const [savedQuote, setSavedQuote] = useDealDraftState<AccessoryQuoteLine[]>("accessoryQuote", []);
  const quote = readAccessoryQuote(savedQuote);
  const setQuote = (update: (items: AccessoryQuoteLine[]) => AccessoryQuoteLine[]) => setSavedQuote(items => update(readAccessoryQuote(items)));
  const [notice, setNotice] = useState("");
  const section = useRef<HTMLElement>(null);
  const quotePanel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!focus || !section.current || !quotePanel.current) return;
    quotePanel.current.open = true;
    section.current.focus();
  }, [focus]);
  let calculated: ReturnType<typeof accessoryQuoteTotal> | undefined;
  let quoteError = "";
  if (quote.length) try { calculated = accessoryQuoteTotal(quote); }
  catch (error) { quoteError = error instanceof Error ? error.message : "Review the quote amounts."; }
  const selected = facts.optionalAccessorySelected === "true";
  function applyQuote() {
    if (!calculated || selected) return;
    onAcceptQuote(accessoryQuoteSelection(quote));
    setNotice("Accepted quote added to this worksheet. Save the draft to keep the updated terms.");
  }
  const field = (label: string, key: keyof BhphFinancingFacts) => <label><span>{label}</span><input value={facts[key]} onChange={event => onChange(key, event.target.value)} /></label>;
  const option = (label: string, key: keyof BhphFinancingFacts) => <label><input type="checkbox" checked={facts[key] === "true"} onChange={event => onChange(key, String(event.target.checked))} /><span>{label}</span></label>;
  return <section ref={section} tabIndex={-1} aria-label="Optional products and accessories" data-deal-state-managed>
    <h3>Optional products & accessories</h3>
    <a href="/retail?area=products" target="_blank" rel="noopener noreferrer">Browse TMS product catalog (new tab)</a>
    <p>Offer or quote products here. Only selected items are added to the deal. Enter each charge once; do not repeat it in other fees or base accessories.</p>
    <details ref={quotePanel}><summary>Itemized accessory quote</summary>
      <p>Quote equipment or installation without changing deal totals. Add the quote only after the customer accepts it.</p>
      {quote.map((line, index) => <div key={index} className={styles.retailFieldGrid}>
        <label><span>Item {index + 1}</span><input value={line.description} maxLength={60} onChange={event => {
          const description = event.target.value; setQuote(items => items.map((item, i) => i === index ? { ...item, description } : item));
        }} /></label>
        <label><span>Price {index + 1}</span><input value={line.amount} inputMode="decimal" maxLength={16} onChange={event => {
          const amount = event.target.value; setQuote(items => items.map((item, i) => i === index ? { ...item, amount } : item));
        }} /></label>
        <button type="button" onClick={() => setQuote(items => items.filter((_, i) => i !== index))}>Remove item {index + 1}</button>
      </div>)}
      <button type="button" disabled={quote.length >= ACCESSORY_QUOTE_LIMIT} onClick={() => setQuote(items => [...items, { description: "", amount: "" }])}>Add quote item</button>
      {quoteError && <p>{quoteError}</p>}
      {calculated && <p><strong>Quote subtotal before tax {cashMoney(calculated.total)}</strong></p>}
      {quote.length > 0 && <button type="button" disabled={!calculated || selected} onClick={applyQuote}>Add accepted quote to deal</button>}
      {selected && <p>Currently on the deal: {facts.optionalAccessoryName || "Accessories"} {facts.optionalAccessoryPrice}. Edits to this quote do not change that selection.</p>}
      {notice && <p role="status">{notice}</p>}
    </details>
    <details><summary>Offer or select optional add-ons</summary>
      {option("Include optional extended warranty / service contract", "optionalWarrantySelected")}
      {facts.optionalWarrantySelected === "true" && <><div className={styles.retailFieldGrid}>{field("Extended warranty / contract name and coverage", "optionalWarrantyName")}{field("Optional warranty price", "optionalWarrantyPrice")}</div><small>For optional coverage of unexpected repairs, not scheduled maintenance. This paid product does not replace included dealer warranty or required coverage.</small></>}
      {option("Include optional accessories / equipment", "optionalAccessorySelected")}
      {facts.optionalAccessorySelected === "true" && <div className={styles.retailFieldGrid}>{field("Optional accessories description", "optionalAccessoryName")}{field("Optional accessories price", "optionalAccessoryPrice")}</div>}
      {option("Include another optional product / package", "optionalOtherSelected")}
      {facts.optionalOtherSelected === "true" && <div className={styles.retailFieldGrid}>
        {field("Additional optional product description", "optionalOtherName")}{field("Additional optional product price", "optionalOtherPrice")}
        <label><span>Additional product tax treatment</span><select value={facts.optionalOtherTaxTreatment} onChange={event => onChange("optionalOtherTaxTreatment", event.target.value)}><option value="">Choose tax treatment</option><option value="MVST_ACCESSORY">Vehicle accessory — include in MVST</option><option value="MAINTENANCE">Optional maintenance — general/local sales tax</option><option value="VERIFIED_OTHER">Other verified tax treatment</option></select></label>
        {facts.optionalOtherTaxTreatment === "MAINTENANCE" && field("Verified combined general/local sales tax rate (%)", "optionalOtherTaxRate")}
        {facts.optionalOtherTaxTreatment === "VERIFIED_OTHER" && field("Verified additional product tax amount", "optionalOtherTaxAmount")}
        {["MAINTENANCE", "VERIFIED_OTHER"].includes(facts.optionalOtherTaxTreatment) && field("Product tax location / verified basis", "optionalOtherTaxReason")}
      </div>}
      <label><span>Optional product quote / selection notes</span><textarea value={facts.optionalProductNotes} onChange={event => onChange("optionalProductNotes", event.target.value)} placeholder="Products discussed, provider, coverage, quoted price or requested options" /></label>
      <p><a href="https://www.revenue.state.mn.us/guide/warranties-recalls-and-service-contracts-0" target="_blank" rel="noreferrer">MN warranty and maintenance tax treatment</a> · <a href="https://www.ag.state.mn.us/Consumer/Publications/BuyACarOptionalProducts.asp" target="_blank" rel="noreferrer">Optional products and payment comparison</a></p>
    </details>
  </section>;
}
