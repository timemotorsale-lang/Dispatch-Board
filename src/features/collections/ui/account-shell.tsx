"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";

import { formatCents } from "../domain/money-dates";
import { STATUS_LABELS, type AccountStatus } from "../domain/status";
import type { getAccountLedger } from "../server/ledger-service";
import type { getAccountUpgrades } from "../server/upgrades-service";
import { ACCOUNT_VIEWS, SECTION_SHEETS, sectionSheetFrom, type SectionView, type AccountView, type PaymentSheet } from "./account-views";
import { DetailsPanel, FlagsPanel, InTabContext, LogContactPanel, MoneyPanel, Timeline, useAccountAction, type AccountDetail } from "./account-workspace";
import { formatWhen, label } from "./client-api";
import { accountRefs, formatDay, formatPhone } from "../domain/account-ref";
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


type Nav = { position: number | null; total: number; backHref: string; backLabel?: string; prevHref: string | null; nextHref: string | null; scoped: boolean; continuation?: { queue: string; candidateId: string | null } };

const INSURANCE_TONE: Record<string, string> = { VERIFIED: "chipGood", EXPIRING_SOON: "chipWarn", EXPIRED: "chipDanger", MISSING: "chipDanger", NOT_STARTED: "chipWarn" };

export function AccountShell({ d, u, l, initialView, initialLog, initialPaymentSheet = "promise", initialSectionSheet, nav }: {
  d: AccountDetail; u: Awaited<ReturnType<typeof getAccountUpgrades>>; l: Awaited<ReturnType<typeof getAccountLedger>>;
  initialView: AccountView; initialLog: string; initialPaymentSheet?: PaymentSheet; initialSectionSheet?: string; nav: Nav;
}) {
  const [view, setView] = useState<AccountView>(initialView);
  const [logChannel, setLogChannel] = useState(initialLog);
  const [callRequest, setCallRequest] = useState(0);
  const [paymentSheet, setPaymentSheet] = useState<PaymentSheet>(initialPaymentSheet);
  const [sheets, setSheets] = useState<Partial<Record<SectionView, string>>>(() => initialView in SECTION_SHEETS ? { [initialView]: sectionSheetFrom(initialView as SectionView, initialSectionSheet) } : {});
  const selectSheet = (section: SectionView, sheet: string) => setSheets(previous => ({ ...previous, [section]: sheet }));
  const a = d.account;
  const claim = useAccountAction(a.id);
  const name = d.customer?.displayName ?? a.buyerNameRaw;
  const frozen = d.activeFlags.some((f: { type: string }) => f.type === "BANKRUPTCY");
  const dpd: number = d.snapshot?.daysPastDue ?? a.daysPastDue ?? 0;
  const due: number = d.snapshot?.amountDueCents ?? a.amountDueCents ?? 0;
  const insurance: string = d.insurance?.effectiveStatus ?? (d.insurance ? d.insurance.status : "NONE");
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
    setView(next);
    if (anchor) setTimeout(() => document.getElementById(anchor)?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };
  const goSheet = (section: SectionView, sheet: string, anchor?: string) => { selectSheet(section, sheet); go(section, anchor); };
  const goPayment = (sheet: PaymentSheet) => { setPaymentSheet(sheet); go("promises", "promise"); };
  const next = u.insight?.next;
  const score = u.insight?.score ?? null;

  const workbook = (section: SectionView, title: string, pages: Record<string, ReactNode>, visibleSheets: readonly (readonly [string, string])[] = SECTION_SHEETS[section]) => (
    <AccountWorkbook id={section} title={title} sheets={visibleSheets} selected={sectionSheetFrom(section, sheets[section])} onSelect={key => selectSheet(section, key)} pages={pages} />
  );
  const panels: Record<AccountView, ReactNode> = {
    overview: (
      <>
        <MoneyPanel d={d} />
        <FollowUpPanel d={d} />
        <section className={styles.panel} aria-labelledby="recent-h">
          <h2 id="recent-h">Recent activity</h2>
          {d.timeline.length ? (
            <ol className={styles.timeline}>
              {d.timeline.slice(0, 6).map((t: { id: string; at: string; title: string; by?: string | null }) => <li key={t.id}><time dateTime={t.at}>{formatWhen(t.at)}</time> · {t.title}{t.by ? <small> · {t.by}</small> : null}</li>)}
            </ol>
          ) : <p className={styles.muted}>Nothing has happened on this account yet.</p>}
          {d.timeline.length > 6 ? <button type="button" className={styles.linkButton} onClick={() => go("history")}>See full history</button> : null}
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
    history: <Timeline d={d} />
  };

  return (
    <>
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
      {a.missingFromImportAt ? <p className={styles.warning}>This account wasn&apos;t in the latest DealerCenter import. <button type="button" className={styles.linkButton} onClick={() => goSheet("details", "account")}>Confirm whether it was paid off, closed, or is still active</button>.</p> : null}

      <section className={styles.strip} aria-label="Account summary">
        <div className={styles.nameBlock}>
          <strong>{name}</strong>
          {[accountRefs(a), a.accountType === "BHPH" ? "BHPH" : "Lease-to-own"].filter(Boolean).join(" · ")}
        </div>
        <div><span className={styles.stripLabel}>Status</span><span className={`${styles.chip} ${dpd >= 30 ? styles.chipDanger : dpd > 0 ? styles.chipWarn : styles.chipGood}`}>{dpd > 0 ? `${dpd} days late` : "Current"}</span><div className={styles.callSub}>{STATUS_LABELS[a.status as AccountStatus] ?? a.status}</div></div>
        <div><span className={styles.stripLabel}>Amount due</span><span className={styles.stripValue}>{formatCents(due)}</span></div>
        <div><span className={styles.stripLabel}>Next due</span><span className={styles.stripValue} style={{ fontSize: 15 }}>{formatDay(d.snapshot?.paymentDueDate)}</span></div>
        <div><span className={styles.stripLabel}>Insurance</span><span className={`${styles.chip} ${INSURANCE_TONE[insurance] ? styles[INSURANCE_TONE[insurance]] : styles.chipNeutral}`}>{insurance === "NONE" ? "Not on file" : insurance === "UNKNOWN" ? "Not verified" : insurance === "NOT_STARTED" ? "Not yet effective" : label(insurance)}</span></div>
      </section>

      {claim.feedback}
      <div className={styles.actionBar} role="toolbar" aria-label="Account actions">
        {d.permissions.canClaim ? <button type="button" disabled={claim.busy} onClick={() => { void claim.run("CLAIM_ACCOUNT", {}); }}>Claim account</button> : null}
        {phone && !callBlocked ? <a className={`${styles.button} ${styles.primary}`} href={`tel:${phone}`} onClick={() => { setLogChannel("CALL_OUT"); setCallRequest(n => n + 1); goSheet("contact", "log", "log"); }}>Call</a> : null}
        {!textBlocked ? <button type="button" onClick={() => goSheet("contact", "message", "message")}>Text</button> : null}
        <button type="button" onClick={() => { setLogChannel("CALL_OUT"); goSheet("contact", "log", "log"); }}>Log contact</button>
        {!frozen ? <button type="button" onClick={() => goPayment("promise")}>Promise</button> : null}
        <button type="button" onClick={() => goPayment("payment")}>Customer paid</button>
        <button type="button" onClick={() => go("overview", "follow-up")}>Follow-up</button>
        <details className={styles.menu}>
          <summary>More actions ▾</summary>
          <div className={styles.menuList}>
            <button type="button" onClick={() => go("insurance")}>Insurance</button>
            <button type="button" onClick={() => goPayment("extensions")}>Extension, fee or credit</button>
            <button type="button" onClick={() => goSheet("recovery", "starter")}>Starter disable or repo</button>
            <button type="button" onClick={() => goSheet("recovery", "skip", "skip")}>Skip-trace checklist</button>
            <button type="button" onClick={() => go("details")}>Flags and contact details</button>
            <button type="button" onClick={() => go("ledger")}>Servicing ledger</button>
            <Link className={styles.button} href={`/collections/accounts/${a.id}/financial-documents`}>Financial documents</Link>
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
                <div style={{ fontWeight: 800, fontSize: 18 }}>{next.action}</div>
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
            {ACCOUNT_VIEWS.map(([key, text]) => (
              <button key={key} type="button" role="tab" id={`tab-${key}`} aria-selected={view === key} aria-controls={`view-${key}`} tabIndex={view === key ? 0 : -1} onClick={() => setView(key)}>{text}</button>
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
    </>
  );
}
