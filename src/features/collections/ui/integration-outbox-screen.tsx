"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { outboxProvider, OUTBOX_PROVIDER_LABELS, type OutboxProvider, type OutboxScenario } from "../domain/integration-outbox";
import { allowedSettlementStatuses, paymentReference, settlementCallback, type SettlementStatus } from "../domain/payment-settlement-rehearsal";
import type { getIntegrationOutbox } from "../server/integrations/outbox";
import { callCollections, formatWhen } from "./client-api";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getIntegrationOutbox>>;
type Row = Data["requests"][number];
const LABELS = { PREPARED: "Needs review", REVIEWED: "Ready to simulate", SIMULATED: "Simulated", FAILED: "Retry review needed", VOIDED: "Voided" };

export function IntegrationOutboxScreen({ data, initialProvider }: { data: Data; initialProvider?: string }) {
  const router = useRouter();
  const [provider, setProvider] = useState<OutboxProvider>(outboxProvider(initialProvider) ? initialProvider : "PAYMENTS");
  const [scenario, setScenario] = useState<OutboxScenario>("STANDARD"), [reference, setReference] = useState(data.reference);
  const [sheet, setSheet] = useState<"QUEUE" | "READINESS">("QUEUE"), [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(""), [error, setError] = useState("");
  const selectedProvider = data.providers.find(p => p.provider === provider)!;
  const request = data.requests.find(r => r.latest.key === selected);
  async function save(input: Record<string, unknown>) {
    if (busy) return;
    setBusy(true); setError(""); setMessage("");
    try { const result = await callCollections<{ message: string; key?: string }>("/api/collections/integrations/outbox", input); if (result.key) setSelected(result.key); setMessage(result.message); if (input.action === "PREPARE" && sheet === "QUEUE" && data.page !== 1) router.replace(`/collections/integrations?sheet=outbox&provider=${provider}`); else router.refresh(); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to save simulation."); }
    finally { setBusy(false); }
  }
  const prepare = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void save({ action: "PREPARE", provider, scenario, reference }); };
  return <>
    <p className={styles.warning}><strong>Live actions locked.</strong> All requests use defined fictional payloads. No customer messages, payments, referrals or real vendor requests are made. Do not enter real customer or credential information.</p>
    <div className={styles.actions}><button className={sheet === "QUEUE" ? styles.primary : ""} aria-pressed={sheet === "QUEUE"} onClick={() => setSheet("QUEUE")}>Test outbox ({data.totalRequests})</button><button className={sheet === "READINESS" ? styles.primary : ""} aria-pressed={sheet === "READINESS"} onClick={() => setSheet("READINESS")}>Vendor evidence</button></div>
    <label>Provider <select value={provider} onChange={e => setProvider(e.target.value as OutboxProvider)}>{data.providers.map(p => <option value={p.provider} key={p.provider}>{p.label} · {p.mode}</option>)}</select></label>
    {error && <p role="alert" className={styles.warning}>{error}</p>}{message && <p role="status" className={styles.notice}>{message}</p>}
    {sheet === "QUEUE" ? <>
      <section className={styles.panel}><h2>Prepare synthetic request</h2><p>{selectedProvider.fixture.description}</p><form className={styles.form} onSubmit={prepare}>
        <label>Scenario<select value={scenario} onChange={e => setScenario(e.target.value as OutboxScenario)}><option value="STANDARD">Normal simulation</option><option value="RETRY_ONCE">Temporary failure, then retry</option></select></label>
        <label>Test reference<input required value={reference} onChange={e => setReference(e.target.value.toUpperCase())} pattern="SIM-[0-9]{8}(-[A-Z0-9]{1,12})?" title="Use SIM-YYYYMMDD or add a synthetic suffix such as -A1" maxLength={25} /></label>
        <div className={styles.actions}><button className={styles.primary} disabled={busy} type="submit">Prepare request</button>{!selectedProvider.canSimulate && <span className={styles.muted}>Preparation only. Enable TEST / DRY_RUN on the server before simulation.</span>}</div>
      </form></section>
      <section className={styles.panel}><h2>Requests</h2><p className={styles.muted}>{data.totalRequests} requests · Page {data.page} of {data.pages}</p>
        {!data.requests.length ? <p>No requests prepared.</p> : <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Reference</th><th>Provider</th><th>Scenario</th><th>State</th><th>Attempts</th><th></th></tr></thead><tbody>{data.requests.map(r => <tr key={r.latest.key}><td>{r.latest.reference}</td><td>{OUTBOX_PROVIDER_LABELS[r.latest.provider]}</td><td>{r.latest.scenario === "STANDARD" ? "Normal" : "Retry"}</td><td><span className={`${styles.badge} ${r.latest.state === "SIMULATED" ? styles.badgeGood : styles.badgeWarn}`}>{r.stale ? "Fixture changed" : LABELS[r.latest.state]}</span></td><td>{r.latest.attempt}</td><td><button type="button" onClick={() => setSelected(r.latest.key)}>{selected === r.latest.key ? "Selected" : "Review"}</button></td></tr>)}</tbody></table></div>}
        <div className={styles.actions}>{data.page > 1 && <Link className={styles.button} href={`/collections/integrations?sheet=outbox&provider=${provider}&page=${data.page - 1}`}>Previous</Link>}{data.page < data.pages && <Link className={styles.button} href={`/collections/integrations?sheet=outbox&provider=${provider}&page=${data.page + 1}`}>Next</Link>}</div>
        {request && <RequestDetail key={`${request.latest.key}:${request.eventId}`} request={request} data={data} busy={busy} save={save} />}
      </section>
    </> : <section className={styles.panel}><h2>{selectedProvider.label} readiness</h2><p className={styles.muted}>Record internal review references only. These do not verify a vendor connection, create an activation approval, or alter server credentials.</p>{selectedProvider.readiness.map(item => <ReadinessRow key={`${provider}:${item.key}:${item.previous?.eventId ?? "new"}`} provider={provider} item={item} busy={busy} save={save} />)}</section>}
  </>;
}

function RequestDetail({ request, data, busy, save }: { request: Row; data: Data; busy: boolean; save: (body: Record<string, unknown>) => Promise<void> }) {
  const [confirmed, setConfirmed] = useState(false);
  const fixture = data.providers.find(p => p.provider === request.latest.provider)!.fixture;
  const active = !["VOIDED", "SIMULATED"].includes(request.latest.state);
  const action = request.latest.state === "REVIEWED" ? "RUN" : "REVIEW";
  const submit = (choice: "REVIEW" | "RUN" | "VOID") => void save({ action: choice, key: request.latest.key, expectedEventId: request.eventId, fixtureHash: request.latest.fixtureHash, confirmed });
  return <section className={styles.panel}><h3>{OUTBOX_PROVIDER_LABELS[request.latest.provider]} · {request.latest.reference}</h3>
    {request.stale ? <p className={styles.warning}>{active ? "The original fixture version has changed. Void this request and prepare a new reference." : "Historical request used an older fixture version. Prepare a new reference for another test."}</p> : <><p>Operation: <code>{fixture.operation}</code> · Synthetic fixture v{request.latest.fixtureVersion}</p><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(fixture.input, null, 2)}</pre></>}
    {request.latest.result && <p>{request.latest.result}</p>}
    {request.latest.provider === "PAYMENTS" && request.latest.state === "SIMULATED" && <PaymentSettlementRehearsal key={`${request.eventId}:${request.settlement?.at(-1)?.id ?? "none"}`} request={request} busy={busy} save={save}/>}
    {active && <><label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> I reviewed this synthetic request and confirm the selected action.</label><div className={styles.actions}><button className={styles.primary} disabled={busy || !confirmed || request.stale || !request.canSimulate} onClick={() => submit(action)}>{action === "RUN" ? "Run simulation" : "Record review"}</button><button disabled={busy || !confirmed} onClick={() => submit("VOID")}>Void request</button>{!request.canSimulate && <span>Set TEST / DRY_RUN before review or run.</span>}</div></>}
    <details><summary>Request history ({request.history.length})</summary><ul>{request.history.map(h => <li key={h.id}>{formatWhen(h.at)} · {LABELS[h.state]}{h.result ? ` · ${h.result}` : ""}</li>)}</ul></details>
  </section>;
}

const CALLBACK_LABELS: Record<SettlementStatus, string> = { CAPTURED: "Captured", DECLINED: "Declined", SETTLED: "Settled", RETURNED: "Returned" };

function PaymentSettlementRehearsal({ request, busy, save }: { request: Row; busy: boolean; save: (body: Record<string, unknown>) => Promise<void> }) {
  const [confirmed, setConfirmed] = useState(false);
  if (!request.settlement) return <p className={styles.warning}>Synthetic settlement history is invalid. Ask an administrator to review it before continuing.</p>;
  const current = request.settlement.at(-1);
  const allowed = allowedSettlementStatuses(current?.callback.status ?? null);
  const blocked = request.stale || !request.canSimulate || busy || !confirmed;
  const submit = (status: SettlementStatus) => void save({ action: "PAYMENT_CALLBACK", key: request.latest.key, expectedEventId: request.eventId, expectedPreviousEventId: current?.id ?? null, callback: settlementCallback(request.latest.key, status), confirmed });
  return <section className={styles.panel}>
    <h3>Payment settlement rehearsal</h3>
    <p><strong>{current ? CALLBACK_LABELS[current.callback.status] : "Awaiting fictional payment"}</strong> · $1.00 USD · No funds moved</p>
    <details><summary>Exact synthetic payment reference</summary><code style={{ overflowWrap: "anywhere" }}>{paymentReference(request.latest.key)}</code></details>
    <p className={styles.muted}>Exercise normalized callback ordering and duplicate delivery without contacting a payment processor. No real payment is posted or reconciled.</p>
    {request.stale || !request.canSimulate ? <p className={styles.warning}>{request.stale ? "The simulation fixture changed. Prepare a new request." : "Payments must be in TEST / DRY_RUN mode."}</p> : <>
      <label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> Confirm fictional callback only</label>
      <div className={styles.actions}>{allowed.map(status => <button key={status} className={styles.primary} type="button" onClick={() => submit(status)} disabled={blocked}>Simulate {CALLBACK_LABELS[status].toLowerCase()}</button>)}{current && <button type="button" onClick={() => submit(current.callback.status)} disabled={blocked}>Replay last callback</button>}</div>
    </>}
    {request.settlement.length > 0 && <details><summary>Callback history ({request.settlement.length})</summary><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Recorded</th><th>Fictional status</th><th>Amount</th></tr></thead><tbody>{request.settlement.map(entry => <tr key={entry.id}><td>{formatWhen(entry.at)}</td><td>{CALLBACK_LABELS[entry.callback.status]}</td><td>$1.00 USD</td></tr>)}</tbody></table></div></details>}
  </section>;
}

function ReadinessRow({ provider, item, busy, save }: { provider: OutboxProvider; item: Data["providers"][number]["readiness"][number]; busy: boolean; save: (body: Record<string, unknown>) => Promise<void> }) {
  const [reference, setReference] = useState(""), [confirmed, setConfirmed] = useState(false);
  const active = item.previous?.entry.action === "RECORD";
  const submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); void save({ action: "RECORD", provider, item: item.key, reference, expectedEventId: item.previous?.eventId ?? null, confirmed }); };
  return <details style={{ margin: "10px 0" }}><summary>{item.label} · <span className={`${styles.badge} ${item.recorded ? styles.badgeGood : styles.badgeWarn}`}>{item.recorded ? "Evidence recorded" : active ? "Fixture changed" : "Needed"}</span></summary>
    {item.previous && <p>{item.previous.entry.action === "WITHDRAW" ? "Withdrawn" : "Recorded"}: {item.previous.entry.reference} · {formatWhen(item.previous.at)}</p>}
    <form className={styles.form} onSubmit={submit}><label>Non-secret document reference<input required value={reference} onChange={e => setReference(e.target.value.toUpperCase())} placeholder="DOC-ABC" pattern="DOC-[A-Z0-9][A-Z0-9-]{2,35}" maxLength={40} /></label><label><input required type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> I reviewed this evidence.</label><div className={styles.actions}><button type="submit" disabled={busy || !confirmed}>Save reference</button>{active && <button type="button" disabled={busy || !confirmed} onClick={() => void save({ action: "WITHDRAW", provider, item: item.key, reference, expectedEventId: item.previous?.eventId ?? null, confirmed })}>Withdraw evidence</button>}</div></form>
  </details>;
}
