"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { getContractOpenings } from "../server/contract-opening";
import type { OpeningIdentity, OpeningTerms } from "../domain/contract-opening";
import type { Installment } from "../domain/ledger";
import { formatCents } from "../domain/money-dates";
import { formatDay } from "../domain/account-ref";
import { callCollections, formatWhen, label } from "./client-api";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getContractOpenings>>;
type Preview = { identity: OpeningIdentity; reference: string; signedEvidence: string; accountType: string; terms: OpeningTerms; installments: Installment[]; policy: { weekendRule: string; holidays: string[] } };
type Prepared = { values: Record<string, unknown>; confirmationHash: string; preview: Preview };

function Schedule({ preview }: { preview: Preview }) {
  const { terms, installments, identity } = preview;
  return <>
    <p><strong>{identity.customerName}</strong> · {identity.vehicleLabel} · {identity.vin ?? identity.stockNumber} · {label(preview.accountType)}</p>
    <p>Agreement {preview.reference} · Signed {formatDay(terms.contractDate)} · {label(terms.calcMethod)} · {label(terms.frequency)}</p>
    <p>{terms.numberOfPayments} payments · Regular {formatCents(terms.paymentAmountCents)} · Final {formatCents(installments.at(-1)?.amountCents)} · {terms.calcMethod === "SIMPLE_INTEREST" ? "Estimated scheduled total" : "Signed total of payments"} {formatCents(terms.totalOfPaymentsCents)}</p>
    {terms.calcMethod === "SIMPLE_INTEREST" && <p>Principal {formatCents(terms.amountFinancedCents)} · APR {(terms.aprBasisPoints ?? 0) / 100}% · Actual interest depends on payment dates.</p>}
    {terms.calcMethod === "FIXED_PAYMENT" && <p>Amount financed: {terms.documented.amountFinanced ? formatCents(terms.amountFinancedCents) : "Not stated"}.</p>}
    {terms.documented.sideNote && <p>Separate signed side note: {formatCents(terms.sideNoteCents)}.</p>}
    <p>Signed evidence location / reference: {preview.signedEvidence}</p>
    <details open><summary>Original payment schedule</summary><p>Due-date rule: {label(preview.policy.weekendRule)}. Confirm the calculated dates and amounts against the signed agreement; this does not establish legal acceptance.</p>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Payment</th><th>Due</th><th>Amount</th>{terms.calcMethod === "SIMPLE_INTEREST" && <><th>Principal</th><th>Interest estimate</th></>}</tr></thead><tbody>{installments.map(i => <tr key={i.number}><td>{i.number}</td><td>{formatDay(i.dueDate)}</td><td>{formatCents(i.amountCents)}</td>{terms.calcMethod === "SIMPLE_INTEREST" && <><td>{formatCents(i.principalCents)}</td><td>{formatCents(i.interestCents)}</td></>}</tr>)}</tbody></table></div>
    </details>
  </>;
}

function OpeningForm({ identity }: { identity: OpeningIdentity }) {
  const router = useRouter();
  const [method, setMethod] = useState("FIXED_PAYMENT");
  const [prepared, setPrepared] = useState<Prepared | null>(null), [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function preview(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setError(""); setNotice(""); setPrepared(null); setConfirmed(false);
    const values = { ...Object.fromEntries(new FormData(e.currentTarget).entries()), customerId: identity.customerId, vehicleId: identity.vehicleId };
    try {
      const result = await callCollections<{ confirmationHash: string; preview: Preview }>("/api/collections/openings", { ...values, action: "PREVIEW" }); setPrepared({ values, ...result });
    } catch (e) { setError(e instanceof Error ? e.message : "Preview failed."); } finally { setBusy(false); }
  }
  async function confirm() {
    if (!prepared || !confirmed || busy) return;
    setBusy(true); setError("");
    try {
      const result = await callCollections<{ openingId: string; message: string }>("/api/collections/openings", { ...prepared.values, action: "OPEN", confirmationHash: prepared.confirmationHash, confirmed: true });
      setNotice(result.message); setPrepared(null); router.push(`/collections/openings?opening=${encodeURIComponent(result.openingId)}`); router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Opening failed."); } finally { setBusy(false); }
  }
  return <section className={styles.panel}>
    <h2>Signed agreement</h2><p>Use only the supported fixed-payment or simple-interest methods. Agreements with other terms must be reviewed outside this opening workflow.</p><p>{identity.customerName} · {identity.vehicleLabel} · {identity.vin ?? identity.stockNumber}</p>
    <form className={styles.form} onSubmit={preview} onChange={() => { setPrepared(null); setConfirmed(false); }}>
      <label>Agreement reference<input name="reference" required maxLength={100} placeholder="Signed contract number" /></label>
      <label>Type<select name="accountType" required defaultValue=""><option value="" disabled>Choose</option><option value="BHPH">BHPH</option><option value="LEASE_TO_OWN">Lease-to-own</option></select></label>
      <label>Signed date<input type="date" name="contractDate" required /></label>
      <label>First payment due<input type="date" name="firstDueDate" required /></label>
      <label>Method in signed agreement<select name="calcMethod" value={method} onChange={e => setMethod(e.target.value)}><option value="FIXED_PAYMENT">Fixed payment</option><option value="SIMPLE_INTEREST">Simple interest</option></select></label>
      <label>Payment frequency<select name="frequency" required defaultValue=""><option value="" disabled>Choose</option><option value="WEEKLY">Weekly</option><option value="BIWEEKLY">Biweekly</option><option value="SEMIMONTHLY">Semimonthly</option><option value="MONTHLY">Monthly</option></select></label>
      <label>Number of payments<input name="numberOfPayments" type="number" min="1" max="1040" step="1" required /></label>
      <label>Regular payment ($)<input name="paymentAmount" type="number" min="0.01" max="20000000" step="0.01" required /></label>
      {method === "FIXED_PAYMENT" ? <label>Signed total of payments ($)<input key="total" name="totalOfPayments" type="number" step="0.01" min="0.01" max="20000000" required /></label> : <label>APR (%)<input key="apr" name="apr" type="number" min="0" max="100" step="0.01" required /></label>}
      <label>Amount financed ($){method === "FIXED_PAYMENT" ? " (if stated)" : ""}<input name="amountFinanced" type="number" min={method === "SIMPLE_INTEREST" ? "0.01" : "0"} max="20000000" step="0.01" required={method === "SIMPLE_INTEREST"} /></label>
      <label>Signed agreement evidence / location<textarea name="signedEvidence" required minLength={5} maxLength={500} placeholder="Where the signed agreement and terms can be reviewed" /></label>
      <details><summary>Other documented terms (optional)</summary><p>These values are recorded as written, not processed as cash. Side-note obligations are separate; fees are recorded as contract terms only, not automatically posted.</p>{[["cashPrice", "Cash price ($)"], ["downPayment", "Down payment ($)"], ["fees", "Fees ($)"], ["sideNote", "Side note ($)"]].map(([name, title]) => <label key={name}>{title}<input name={name} type="number" min="0" max="20000000" step="0.01" /></label>)}</details>
      <div className={styles.actions}><button type="submit" disabled={busy}>Preview schedule</button></div>
    </form>
    {error && <p role="alert" className={styles.warning}>{error}</p>}{notice && <p role="status" className={styles.notice}>{notice}</p>}
    {prepared && <section className={styles.panel}><h3>Review the original schedule</h3><Schedule preview={prepared.preview} /><label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> I reviewed the signed agreement and confirm the customer, vehicle, stated terms and displayed schedule.</label><div className={styles.actions}><button type="button" disabled={!confirmed || busy} className={styles.primary} onClick={confirm}>Open standalone contract</button></div></section>}
  </section>;
}

function RecordAction({ openingId, action, candidate }: { openingId: string; action: "VOID" | "ATTACH"; candidate?: NonNullable<Data["candidate"]> }) {
  const router = useRouter();
  const [message, setMessage] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const form = new FormData(e.currentTarget); setBusy(true); setError(""); setMessage("");
    try {
      const result = await callCollections<{ message: string }>("/api/collections/openings", { action, openingId, accountId: candidate?.id, accountVersion: candidate?.version, reason: form.get("reason"), confirmed: form.get("confirm") === "on" });
      setMessage(result.message); router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "The request failed."); } finally { setBusy(false); }
  }
  return <form className={styles.form} onSubmit={submit}><label>{action === "ATTACH" ? "Evidence that this is the same signed contract" : "Correction reason"}<textarea name="reason" required minLength={5} maxLength={500} /></label><label><input name="confirm" type="checkbox" required />{action === "ATTACH" ? " I verified the signed agreement and imported account match. Existing financial balances and payment history will not be changed." : " I confirm this opening is incorrect. The original record remains in the audit history."}</label><div className={styles.actions}><button type="submit" disabled={busy}>{action === "ATTACH" ? "Attach signed schedule" : "Void opening"}</button></div>{error && <p role="alert" className={styles.warning}>{error}</p>}{message && <p role="status" className={styles.notice}>{message}</p>}</form>;
}

function ShadowEntries({ selected }: { selected: NonNullable<Data["selected"]> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false), [action, setAction] = useState("PAYMENT"), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const { shadowState: state, entries } = selected;
  const returned = new Set(entries.map(e => e.reversesTransactionId).filter(Boolean));
  const reversible = entries.filter(e => e.type === "PAYMENT" && !returned.has(e.id));
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const form = e.currentTarget; const values = new FormData(form); setBusy(true); setError(""); setNotice("");
    try {
      const result = await callCollections<{ message: string }>("/api/collections/openings", { ...Object.fromEntries(values.entries()), openingId: selected.id, action, confirmed: values.get("confirm") === "on" });
      setNotice(result.message); form.reset(); setAction("PAYMENT"); router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Evidence recording failed."); } finally { setBusy(false); }
  }
  return <section className={styles.panel}><h3>Standalone shadow ledger</h3>
    {selected.status === "OPEN" && <><p><strong>Calculated outstanding {formatCents(state.totalBalanceCents)}</strong> · as of {formatDay(state.asOf)} · Calculated past due {formatCents(state.pastDueCents)} ({state.daysPastDue} days)</p><p>Calculated from the signed terms and recorded evidence only. DealerCenter remains authoritative; not a payment demand, official payoff or statement.</p>{state.warnings.map(w => <p key={w} className={styles.warning}>{w}</p>)}</>}
    <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Effective date</th><th>Entry</th><th>Source reference</th><th>Amount</th><th>Evidence location</th></tr></thead><tbody>{entries.map(e => <tr key={e.id}><td>{formatDay(e.effectiveDate)}</td><td>{label(e.type)}{returned.has(e.id) ? " (returned)" : ""}</td><td>{e.reference}</td><td>{formatCents(e.amountCents)}</td><td>{e.evidence}</td></tr>)}</tbody></table></div>
    {!entries.length && <p>No payment evidence recorded on this opening.</p>}
    {selected.status === "OPEN" && <details><summary>Record already-observed payment / return</summary><form className={styles.form} onSubmit={submit}><label>Entry type<select value={action} onChange={e => setAction(e.target.value)}><option value="PAYMENT">Payment evidence</option><option value="RETURN" disabled={!reversible.length}>Returned payment evidence</option></select></label>{action === "PAYMENT" ? <label>Observed amount ($)<input name="amount" type="number" min="0.01" max="20000000" step="0.01" required /></label> : <label>Original recorded payment<select name="targetId" required defaultValue=""><option value="" disabled>Choose payment</option>{reversible.map(e => <option key={e.id} value={e.id}>{e.reference} · {formatDay(e.effectiveDate)} · {formatCents(e.amountCents)}</option>)}</select></label>}<label>Actual evidence date<input name="effectiveDate" type="date" min={selected.terms.contractDate} max={state.asOf} required /></label><label>Unique source transaction reference<input name="reference" maxLength={100} required /></label><label>Evidence location / note<textarea name="evidence" minLength={5} maxLength={500} required /></label><label><input type="checkbox" name="confirm" required /> I verified this entry against observed evidence. This does not receive, refund or settle money.</label><div className={styles.actions}><button type="submit" disabled={busy}>Record shadow evidence</button></div></form>{error && <p className={styles.warning} role="alert">{error}</p>}{notice && <p className={styles.notice} role="status">{notice}</p>}</details>}
  </section>;
}

export function ContractOpeningsScreen({ data }: { data: Data }) {
  const url = (values: Record<string, string>) => `/collections/openings?${new URLSearchParams({ customer: data.customer, vehicle: data.vehicle, customerId: data.customerId, vehicleId: data.vehicleId, ...values })}`;
  return <>
    <section className={styles.panel}>
      <h2>Existing contract openings ({data.count})</h2>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Agreement</th><th>Customer / vehicle</th><th>Signed date</th><th>Status</th></tr></thead><tbody>{data.rows.map(row => <tr key={row.id}><td><Link href={`/collections/openings?opening=${encodeURIComponent(row.id)}`} aria-current={data.selected?.id === row.id ? "page" : undefined}>{row.reference}</Link></td><td>{row.identity.customerName}<br />{row.identity.vehicleLabel}</td><td>{formatDay(row.contractDate)}</td><td>{label(row.status)}</td></tr>)}</tbody></table></div>
      {!data.rows.length && <p>No standalone contracts have been opened.</p>}
      <div className={styles.actions}>{data.page > 1 && <Link href={url({ page: String(data.page - 1) })}>Previous</Link>}<span>Page {data.page}</span>{data.page * data.pageSize < data.count && <Link href={url({ page: String(data.page + 1) })}>Next</Link>}</div>
    </section>
    {data.openingId && !data.selected && <p className={styles.warning}>This opening is not available.</p>}
    {data.selected && <section className={styles.panel}>
      <h2>{data.selected.reference} · {label(data.selected.status)}</h2><p>Recorded {formatWhen(data.selected.createdAt)}. This schedule does not represent payments already made or an official balance.</p><Schedule preview={data.selected} /><ShadowEntries key={data.selected.id} selected={data.selected} />
      {data.selected.status === "OPEN" && <Link href={`/collections/openings/${encodeURIComponent(data.selected.id)}/financial-documents`} className={styles.button}>Financial review documents</Link>}
      <Link href={`/collections/openings/${encodeURIComponent(data.selected.id)}/financial-documents?history=1`} className={styles.button}>Retained financial document history</Link>
      {data.selected.status === "ATTACHED" && data.selected.attachedAccountId && <Link href={`/collections/accounts/${encodeURIComponent(data.selected.attachedAccountId)}?view=ledger`} className={styles.button}>Open linked ledger</Link>}
      {data.selected.status === "VOIDED" && <p>Void reason: {data.selected.voidReason}</p>}
      {data.selected.status === "OPEN" && <><h3>Attach when imported</h3><p>While DealerCenter remains authoritative, standalone payment evidence remains separate. Attach only to a current matching imported account. If this opening has payment evidence, each entry must match an exact imported history reference in the existing ledger; no financial entry is reposted.</p>
        <form method="get" className={styles.form} action="/collections/openings"><input type="hidden" name="opening" value={data.selected.id} /><label>Exact DealerCenter Account ID<input name="reference" defaultValue={data.reference} required /></label><button type="submit">Find imported account</button></form>
        {data.reference && !data.candidate && <p>No imported account matches that ID in this company.</p>}
        {data.candidate && <div><p>{data.candidate.reference} · {data.candidate.customer} · {data.candidate.vehicle}</p><p>{data.candidate.evidence}</p>{data.candidate.blocked ? <><p className={styles.warning}>{data.candidate.blocked}</p><Link href={`/collections/accounts/${encodeURIComponent(data.candidate.id)}?view=ledger`}>Review imported account ledger</Link></> : <RecordAction key={`attach:${data.candidate.id}:${data.candidate.version}`} openingId={data.selected.id} action="ATTACH" candidate={data.candidate} />}</div>}
        {data.selected.entries.length ? <p>Void unavailable: recorded payment evidence must be preserved and reconciled.</p> : <details><summary>Void an incorrect opening</summary><RecordAction key={data.selected.id} openingId={data.selected.id} action="VOID" /></details>}
      </>}
    </section>}
    <section className={styles.panel}>
      <h2>New signed agreement</h2><p>Choose the existing customer and vehicle from Dispatch Board.</p>
      <form className={styles.form} method="get" action="/collections/openings"><label>Find customer (name / customer number)<input name="customer" defaultValue={data.customer} /></label><label>Find vehicle (VIN / stock / vehicle number)<input name="vehicle" defaultValue={data.vehicle} /></label><input name="customerId" value={data.customerId} type="hidden" /><input name="vehicleId" value={data.vehicleId} type="hidden" /><div className={styles.actions}><button type="submit">Search</button><Link href="/collections/openings">Clear selection</Link></div></form>
      {data.chosenCustomer && <p>Selected customer: <strong>{data.chosenCustomer.displayName}</strong> · {data.chosenCustomer.customerNumber}</p>}
      {data.customer && <div className={styles.actions}>{data.customers.map(c => <Link key={c.id} className={styles.button} href={url({ customerId: c.id })}>{c.displayName} · {c.customerNumber}</Link>)}{!data.customers.length && <p>No matching active customers.</p>}</div>}
      {data.chosenVehicle && <p>Selected vehicle: <strong>{data.chosenVehicle.label}</strong> · {data.chosenVehicle.stockNumber ?? data.chosenVehicle.vin}</p>}
      {data.vehicle && <div className={styles.actions}>{data.vehicles.map(v => <Link key={v.id} className={styles.button} href={url({ vehicleId: v.id })}>{v.label} · {v.stockNumber ?? v.vin ?? v.vehicleNumber}</Link>)}{!data.vehicles.length && <p>No matching canonical vehicles.</p>}</div>}
    </section>
    {data.identity ? <OpeningForm key={`${data.identity.customerId}:${data.identity.vehicleId}`} identity={data.identity} /> : data.customerId && data.vehicleId ? <p className={styles.warning}>The selected customer or vehicle is unavailable or lacks a VIN / stock number.</p> : null}
  </>;
}
