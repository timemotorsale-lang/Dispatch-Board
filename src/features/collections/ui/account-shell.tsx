"use client";

import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";

import { formatCents } from "../domain/money-dates";
import type { getAccountLedger } from "../server/ledger-service";
import type { getAccountUpgrades } from "../server/upgrades-service";
import { ACCOUNT_VIEWS, SECTION_SHEETS, sectionSheetFrom, type SectionView, type AccountView, type PaymentSheet } from "./account-views";
import { DetailsPanel, FlagsPanel, InTabContext, LogContactPanel, MoneyPanel, Timeline, useAccountAction, type AccountDetail } from "./account-workspace";
import { formatWhen, label } from "./client-api";
import { formatDay, formatPhone } from "../domain/account-ref";
import styles from "./collections.module.css";
import { InsurancePanel } from "./insurance-panel";
import { LedgerPanel } from "./ledger-panel";
import { MessagesPanel } from "./messages-panel";
import { PromisesPanel } from "./promises-panel";
import { RecoveryPanel } from "./recovery-panel";
import { AccountWorkbook } from "./account-workbook";
import { FollowUpPanel } from "./account-follow-up-panel";
import { contactPoints } from "./contact-points";
import { consentForAddress } from "../domain/messaging";
import { ChargeOffPanel, ExtensionsAndFeesPanel, SkipPanel } from "./upgrades-panels";
import { AccountSummary, ServicingLedgerSummary } from "./account-summary";
import { AccountDocumentHub } from "./account-document-hub";


type Nav = { position: number | null; total: number; backHref: string; backLabel?: string; prevHref: string | null; nextHref: string | null; scoped: boolean; continuation?: { queue: string; candidateId: string | null } };

export function AccountShell({ d, u, l, initialView, initialLog, initialPaymentSheet = "promise", initialSectionSheet, nav }: {
  d: AccountDetail; u: Awaited<ReturnType<typeof getAccountUpgrades>>; l: Awaited<ReturnType<typeof getAccountLedger>>;
  initialView: AccountView; initialLog: string; initialPaymentSheet?: PaymentSheet; initialSectionSheet?: string; nav: Nav;
}) {
  const [view, setView] = useState<AccountView>(initialView);
  const [logChannel, setLogChannel] = useState(initialLog);
  const [callRequest, setCallRequest] = useState(0);
  const [paymentSheet, setPaymentSheet] = useState<PaymentSheet>(initialPaymentSheet);
  const moreMenu = useRef<HTMLDetailsElement>(null);
  const [sheets, setSheets] = useState<Partial<Record<SectionView, string>>>(() => initialView in SECTION_SHEETS ? { [initialView]: sectionSheetFrom(initialView as SectionView, initialSectionSheet) } : {});
  const selectSheet = (section: SectionView, sheet: string) => setSheets(previous => ({ ...previous, [section]: sheet }));
  const a = d.account;
  const claim = useAccountAction(a.id);
  const frozen = d.activeFlags.some((f: { type: string }) => f.type === "BANKRUPTCY");
  const phone: string | null = a.primaryPhone ?? null;
  const documentedPhone = contactPoints("CALL_OUT", a, d.customer)[0];
  const documentedEmail = contactPoints("EMAIL_OUT", a, d.customer)[0];
  const collector = d.assignedCollectorName ?? (a.assignedCollectorUserId ? "Staff" : "Unassigned");
  const smsConsent = consentForAddress(d.consents, "SMS", a.primaryPhone);
  const contactHold = d.activeFlags.some((f: { type: string; scope: string | null }) => ["BANKRUPTCY", "ATTORNEY_REPRESENTED", "DECEASED"].includes(f.type) || ["NO_CONTACT", "ATTORNEY_ONLY"].includes(f.scope ?? ""));
  const callBlocked = contactHold || d.activeFlags.some((f: { scope: string | null }) => f.scope === "NO_CALL");
  const textBlocked = contactHold || smsConsent?.status === "REVOKED" || d.activeFlags.some((f: { scope: string | null }) => f.scope === "NO_TEXT");
  const textStatus = textBlocked ? "Restricted" : !a.primaryPhone ? "No number on file" : smsConsent?.status === "GRANTED" ? "Account consent recorded — preview checks restrictions" : "Consent not verified";
  const go = (next: AccountView, anchor?: string) => {
    if (moreMenu.current) moreMenu.current.open = false;
    setView(next);
    if (anchor) setTimeout(() => document.getElementById(anchor)?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };
  const goSheet = (section: SectionView, sheet: string, anchor?: string) => { selectSheet(section, sheet); go(section, anchor); };
  const goPayment = (sheet: PaymentSheet) => { setPaymentSheet(sheet); go("promises", "promise"); };
  const next = u.insight?.next;
  const score = u.insight?.score ?? null;
  const financialContext = new URLSearchParams();
  if (nav.continuation?.queue) financialContext.set("queue", nav.continuation.queue);
  if (nav.backLabel === "Back to report") financialContext.set("reportReturn", nav.backHref);
  const financialHref = `/collections/accounts/${encodeURIComponent(a.id)}/financial-documents${financialContext.size ? `?${financialContext}` : ""}`;
  const libraryHref = `/collections/accounts/${encodeURIComponent(a.id)}/document-library${financialContext.size ? `?${financialContext}` : ""}`;

  const workbook = (section: SectionView, title: string, pages: Record<string, ReactNode>, visibleSheets: readonly (readonly [string, string])[] = SECTION_SHEETS[section]) => (
    <AccountWorkbook id={section} title={title} sheets={visibleSheets} selected={sectionSheetFrom(section, sheets[section])} onSelect={key => selectSheet(section, key)} pages={pages} />
  );
  const panels: Record<AccountView, ReactNode> = {
    overview: (
      <>
        <div className={styles.accountOverviewGrid}>
          <div>
            <MoneyPanel d={d} />
            <section className={styles.panel} aria-labelledby="servicing-terms-h">
              <h2 id="servicing-terms-h">Local servicing contract</h2>
              {l.contract ? <>
                <dl className={styles.accountFacts}>
                  <div><dt>Calculation</dt><dd>{label(l.contract.calcMethod)}</dd></div>
                  <div><dt>Original payments</dt><dd>{l.contract.numberOfPayments}</dd></div>
                  <div><dt>Frequency</dt><dd>{label(l.contract.frequency)}</dd></div>
                  <div><dt>Contract payment</dt><dd>{formatCents(l.contract.paymentAmountCents)}</dd></div>
                  <div><dt>APR</dt><dd>{l.contract.aprBasisPoints == null ? "Not on file" : `${(l.contract.aprBasisPoints / 100).toFixed(2)}%`}</dd></div>
                  <div><dt>Schedule</dt><dd>{l.scheduleVersion == null ? "Not on file" : `Version ${l.scheduleVersion}`}</dd></div>
                </dl>
                <p className={styles.muted}>Verify recorded terms against the signed agreement and reconcile historical entries before relying on the calculated balance.</p>
              </> : <p className={styles.muted}>No servicing contract recorded. {l.canPost ? "Record signed terms to unlock the payment schedule, ledger and contract-backed reports." : "Ask the Collections manager to record the signed terms."}</p>}
              <button type="button" className={l.contract ? styles.linkButton : styles.primary} onClick={() => goSheet("ledger", "contract")}>{l.contract ? "Review servicing contract" : l.canPost ? "Set up servicing contract" : "Review contract requirements"}</button>
            </section>
          </div>
          <div>
            <section className={styles.panel} aria-labelledby="arrangements-h">
              <h2 id="arrangements-h">Open promises</h2>
              {d.openPromises.length ? <ul className={styles.accountShortList}>
                {d.openPromises.slice(0, 3).map((p: { id: string; amountCents: number; date: string; source: string }) => <li key={p.id}><strong>{formatCents(p.amountCents)}</strong><span>{formatDay(p.date)}{p.source === "IMPORTED_FROM_DMS" ? " · Imported" : ""}</span></li>)}
              </ul> : <p className={styles.muted}>No open promises in loaded records.</p>}
              <button type="button" className={styles.linkButton} onClick={() => goPayment("promise")}>Review promises</button>
            </section>
            <FollowUpPanel d={d} />
          </div>
        </div>
        <section className={styles.panel} aria-labelledby="recent-h">
          <h2 id="recent-h">Recent activity</h2>
          {d.timeline.length ? (
            <div className={styles.tableWrap}><table className={styles.table}>
              <thead><tr><th scope="col">When</th><th scope="col">Activity</th><th scope="col">By</th></tr></thead>
              <tbody>{d.timeline.slice(0, 6).map((t: { id: string; at: string; title: string; by?: string | null }) => <tr key={t.id}><td><time dateTime={t.at}>{formatWhen(t.at)}</time></td><td>{t.title}</td><td>{t.by ?? "-"}</td></tr>)}</tbody>
            </table></div>
          ) : <p className={styles.muted}>Nothing has happened on this account yet.</p>}
          {d.timeline.length > 0 ? <button type="button" className={styles.linkButton} onClick={() => go("history")}>See full history</button> : null}
        </section>
      </>
    ),
    contact: workbook("contact", "Contact and texts", {
      log: <LogContactPanel key={logChannel + ":" + callRequest} d={d} initialChannel={logChannel || "CALL_OUT"} continuation={nav.continuation} />,
      message: <MessagesPanel d={d} part="message" />,
      consent: <MessagesPanel d={d} part="consent" />,
      "contact-history": <Timeline d={{ ...d, timeline: d.timeline.filter((t: { kind: string }) => ["contact", "message-out", "message-in"].includes(t.kind)) }} />
    }),
    promises: <PromisesPanel d={d} sheet={paymentSheet} onSheetChange={setPaymentSheet} extensions={<ExtensionsAndFeesPanel d={d} u={u} />} />,
    insurance: workbook("insurance", "Insurance", {
      policy: <InsurancePanel d={d} part="policy" />, proof: <InsurancePanel d={d} part="proof" />, missing: <InsurancePanel d={d} part="missing" />
    }),
    recovery: workbook("recovery", "Starter and repo", {
      starter: <RecoveryPanel d={d} part="starter" />, repo: <RecoveryPanel d={d} part="repo" />, letters: <RecoveryPanel d={d} part="letters" />,
      skip: <SkipPanel d={d} u={u} />, chargeoff: <ChargeOffPanel d={d} u={u} />
    }),
    ledger: workbook("ledger", "Ledger", {
      contract: <LedgerPanel d={d} l={l} part="contract" />, schedule: <LedgerPanel d={d} l={l} part="schedule" />, entries: <LedgerPanel d={d} l={l} part="entries" />, post: <LedgerPanel d={d} l={l} part="post" />
    }, SECTION_SHEETS.ledger.filter(([key]) => key === "contract" || (l.contract && (key !== "post" || l.canPost)))),
    details: workbook("details", "Flags and details", {
      details: <DetailsPanel d={d} part="details" />, link: <DetailsPanel d={d} part="link" />, flags: <FlagsPanel d={d} />, account: <DetailsPanel d={d} part="account" />
    }),
    history: <Timeline d={d} />,
    documents: <AccountDocumentHub d={d} financialHref={financialHref} libraryHref={libraryHref} hasSchedule={Boolean(l.contract)} onOpen={destination => {
      if (destination === "insurance-proof") goSheet("insurance", "proof");
      else if (destination === "insurance-policy") goSheet("insurance", "policy");
      else if (destination === "letters") goSheet("recovery", "letters");
      else if (destination === "flags") goSheet("details", "flags");
      else if (destination === "ledger-schedule") goSheet("ledger", "schedule");
    }} />
  };

  return (
    <div className={styles.accountConsole}>
      <div className={styles.topbar}>
        <Link href={nav.backHref}>← {nav.backLabel ?? "Back to queue"}</Link>
        {nav.position ? (
          <span className={styles.actions}>
            <span className={styles.muted}>{nav.position} of {nav.total} in this queue</span>
            {nav.prevHref ? <Link className={styles.button} href={nav.prevHref} aria-label="Previous account">↑ Previous</Link> : null}
            {nav.nextHref ? <Link className={`${styles.button} ${styles.primary}`} href={nav.nextHref} aria-label="Next account">Next account ↓</Link> : null}
          </span>
        ) : nav.scoped ? <span className={styles.muted}>No longer matches this queue. Return to the filtered list to continue.</span> : null}
      </div>

      {frozen ? <p className={styles.freeze} role="alert">Bankruptcy freeze: no texts, emails, starter disables, repossession steps or letters. Review with your bankruptcy attorney before doing anything.</p> : null}
      {a.missingFromImportAt ? <p className={styles.warning}>This account wasn&apos;t in the latest account import. <button type="button" className={styles.linkButton} onClick={() => goSheet("details", "account")}>Confirm whether it was paid off, closed, or is still active</button>.</p> : null}

      <AccountSummary d={d} />
      <ServicingLedgerSummary ledger={l} onOpen={() => goSheet("ledger", "contract")} />

      {claim.feedback}
      <div className={styles.actionBar} role="group" aria-label="Account actions">
        {d.permissions.canClaim ? <button type="button" disabled={claim.busy} onClick={() => { void claim.run("CLAIM_ACCOUNT", {}); }}>Claim account</button> : null}
        {phone && !callBlocked ? <a className={`${styles.button} ${styles.primary}`} href={`tel:${phone}`} onClick={() => { setLogChannel("CALL_OUT"); setCallRequest(n => n + 1); goSheet("contact", "log", "log"); }}>Call</a> : null}
        {!textBlocked ? <button type="button" onClick={() => goSheet("contact", "message", "message")}>Text</button> : null}
        <button type="button" onClick={() => { setLogChannel("CALL_OUT"); goSheet("contact", "log", "log"); }}>Log contact</button>
        {!frozen ? <button type="button" onClick={() => goPayment("promise")}>Add promise</button> : null}
        <button type="button" className={!phone || callBlocked ? styles.primary : undefined} onClick={() => goPayment("payment")}>Record payment</button>
        <button type="button" onClick={() => go("overview", "follow-up")}>Follow-up</button>
        <button type="button" onClick={() => goPayment("extensions")}>Fee / credit</button>
        <Link className={styles.button} href={libraryHref}>Document Library / Print Forms</Link>
        <details ref={moreMenu} className={styles.menu}>
          <summary>More actions ▾</summary>
          <div className={styles.menuList}>
            <button type="button" onClick={() => go("insurance")}>Insurance</button>
            {!frozen ? <button type="button" onClick={() => goPayment("plan")}>Payment plan</button> : null}
            <button type="button" onClick={() => goPayment("extensions")}>Extensions</button>
            <button type="button" onClick={() => goSheet("recovery", "starter")}>Starter disable or repo</button>
            <button type="button" onClick={() => goSheet("recovery", "skip", "skip")}>Skip-trace checklist</button>
            <button type="button" onClick={() => go("details")}>Flags and contact details</button>
            <button type="button" onClick={() => go("ledger")}>Servicing ledger</button>
            <Link className={styles.button} href={financialHref}>Financial documents</Link>
            <button type="button" onClick={() => go("history")}>Full history</button>
          </div>
        </details>
      </div>

      <div className={styles.workspace}>
        <aside className={styles.aside} aria-label="Customer and vehicle">
          <h2>Customer</h2>
          <dl>
            <dt>Mobile</dt><dd>{phone ? (callBlocked ? formatPhone(phone) : <a href={`tel:${phone}`}>{formatPhone(phone)}</a>) : documentedPhone ? <>{formatPhone(documentedPhone)} <small>(CRM — confirm before messaging)</small></> : "Not on file"}</dd>
            <dt>Email</dt><dd>{a.primaryEmail ?? (documentedEmail ? <>{documentedEmail} <small>(CRM — confirm before messaging)</small></> : "Not on file")}</dd>
            <dt>Language</dt><dd>{({ EN: "English", ES: "Spanish", SO: "Somali", SW: "Swahili" } as Record<string, string>)[a.preferredLanguage] ?? a.preferredLanguage}</dd>
            <dt>Texts</dt><dd>{textBlocked ? <span className={styles.reasonDanger}>{textStatus}</span> : textStatus}</dd>
            <dt>Collector</dt><dd>{collector}</dd>
            <dt>Last contact</dt><dd>{formatWhen(a.lastContactAt)}</dd>
            {d.customer ? null : <><dt>Customer record</dt><dd><button type="button" className={styles.linkButton} onClick={() => goSheet("details", "link")}>Not linked: link now</button></dd></>}
          </dl>
          {d.supplementalDetails && <details>
              <summary>Imported customer / vehicle details</summary>
              <p className={styles.muted}>Source evidence as of {formatDay(d.supplementalDetails.asOfDate)}. Verify before contact or vehicle action; not consent.</p>
              <dl><dt>Home phone (unverified)</dt><dd>{d.supplementalDetails.homePhone || "Not reported"}</dd><dt>Street (unverified)</dt><dd>{d.supplementalDetails.street || "Not reported"}</dd><dt>Vehicle</dt><dd>{d.supplementalDetails.vehicle || "Not reported"}</dd><dt>VIN (unverified)</dt><dd>{d.supplementalDetails.vin || "Not reported"}</dd></dl>
            </details>}
            <h2>Vehicle</h2>
          <dl>
            <dt>Vehicle</dt><dd>{d.vehicle ? <Link href={`/vehicles/360/${d.vehicle.id}`}>{[d.vehicle.year, d.vehicle.make, d.vehicle.model].filter(Boolean).join(" ") || d.vehicle.vehicleNumber}</Link> : a.vehicleDescriptionRaw ?? "—"}</dd>
            <dt>Stock / VIN</dt><dd>{a.stockNumberRaw ?? "—"}{a.vin ? ` · ${a.vin}` : ""}</dd>
            <dt>GPS</dt><dd>{a.gpsDeviceSerial ? `Device ${a.gpsDeviceSerial}` : "Serial not on file"} · {a.gpsDisclosedInContract === true ? "disclosed" : a.gpsDisclosedInContract === false ? "not disclosed" : "disclosure not checked"}</dd>
          </dl>
          {d.activeFlags.length ? (
            <>
              <h2>Flags</h2>
              <p>{d.activeFlags.map((f: { id: string; type: string; scope: string | null }) => <span key={f.id} className={`${styles.badge} ${f.type === "BANKRUPTCY" ? styles.badgePurple : styles.badgeWarn}`} style={{ margin: 2 }}>{label(f.type)}{f.scope ? `: ${label(f.scope)}` : ""}</span>)}</p>
            </>
          ) : null}
          <button type="button" onClick={() => goSheet("details", "details")}>Edit details</button>
        </aside>

        <div style={{ minWidth: 0 }}>
          {next ? (
            <section className={styles.nextCard} aria-label="Do this next">
              <div>
                <small>Do this next</small>
                <div style={{ fontWeight: 750, fontSize: 15 }}>{next.action}</div>
                <div className={styles.callSub}>{next.reason}</div>
                {u.insight?.factors.length ? <details><summary>Risk evidence</summary>
                  <ul className={styles.timeline}>{u.insight.factors.map(f => <li key={f.key}><strong>+{f.points}</strong> {f.label}: {f.detail}</li>)}</ul>
                  <small>Rule-based guidance only; verify evidence before decisions.</small>
                </details> : null}
              </div>
              {score !== null ? (
                <div>
                  <small>Risk</small>
                  <div className={`${styles.riskBig} ${score >= 60 ? styles.riskHigh : score >= 30 ? styles.riskMid : styles.riskLow}`}>{score}</div>
                </div>
              ) : null}
            </section>
          ) : null}

          <div role="tablist" aria-label="Account sections" className={styles.tabbar}>
            {ACCOUNT_VIEWS.map(([key, text], index) => (
              <button key={key} type="button" role="tab" id={`tab-${key}`} aria-selected={view === key} aria-controls={`view-${key}`} tabIndex={view === key ? 0 : -1} onClick={() => go(key)} onKeyDown={event => {
                const length = ACCOUNT_VIEWS.length;
                const nextIndex = event.key === "ArrowRight" ? (index + 1) % length : event.key === "ArrowLeft" ? (index + length - 1) % length : event.key === "Home" ? 0 : event.key === "End" ? length - 1 : -1;
                if (nextIndex < 0) return;
                event.preventDefault();
                const nextKey = ACCOUNT_VIEWS[nextIndex][0];
                go(nextKey);
                document.getElementById(`tab-${nextKey}`)?.focus();
              }}>{text}</button>
            ))}
          </div>
          <InTabContext.Provider value={true}>
            {ACCOUNT_VIEWS.map(([key]) => (
              <div key={key} role="tabpanel" id={`view-${key}`} aria-labelledby={`tab-${key}`} hidden={view !== key} className={styles.tabPanel}>
                {view === key ? panels[key] : null}
              </div>
            ))}
          </InTabContext.Provider>
        </div>
      </div>
    </div>
  );
}
