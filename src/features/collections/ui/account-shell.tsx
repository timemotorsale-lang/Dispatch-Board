"use client";

import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";

import { formatCents } from "../domain/money-dates";
import type { getAccountLedger } from "../server/ledger-service";
import type { getAccountUpgrades } from "../server/upgrades-service";
import { ACCOUNT_VIEWS, ACCOUNT_GROUPS, accountGroupFor, guidanceDestination, SECTION_SHEETS, sectionSheetFrom, type SectionView, type AccountView, type PaymentSheet } from "./account-views";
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
import { AccountSummary, ServicingLedgerSummary } from "./account-summary";
import { AccountDocumentHub } from "./account-document-hub";
import { AccountPaymentEvidence } from "./account-payment-evidence";
import { AccountPerformancePanel } from "./performance-screen";
import { CollectionsActivity } from "./account-activity";
import type { TimelineItem } from "../server/account-service";
import type { AccountActivity } from "../domain/account-activity";
import wb from "./account-workbench.module.css";


type Nav = { position: number | null; total: number; backHref: string; backLabel?: string; prevHref: string | null; nextHref: string | null; scoped: boolean; continuation?: { queue: string; candidateId: string | null } };

export function AccountShell({ d, u, l, initialView, initialLog, initialPaymentSheet = "promise", initialSectionSheet, nav }: {
  d: AccountDetail; u: Awaited<ReturnType<typeof getAccountUpgrades>>; l: Awaited<ReturnType<typeof getAccountLedger>>;
  initialView: AccountView; initialLog: string; initialPaymentSheet?: PaymentSheet; initialSectionSheet?: string; nav: Nav;
}) {
  const [view, setView] = useState<AccountView>(initialView);
  const [logChannel, setLogChannel] = useState(initialLog);
  const [callRequest, setCallRequest] = useState(0);
  const [paymentSheet, setPaymentSheet] = useState<PaymentSheet>(initialPaymentSheet);
  const [customerExpanded, setCustomerExpanded] = useState(false);
  const [noteRequest, setNoteRequest] = useState(0);
  const [followUpNote, setFollowUpNote] = useState<AccountActivity | null>(null);
  const moreMenu = useRef<HTMLDetailsElement>(null);
  const [sheets, setSheets] = useState<Partial<Record<SectionView, string>>>(() => initialView in SECTION_SHEETS ? { [initialView]: sectionSheetFrom(initialView as SectionView, initialSectionSheet ?? (initialView === "contact" && initialLog ? "log" : undefined)) } : {});
  const selectSheet = (section: SectionView, sheet: string) => setSheets(previous => ({ ...previous, [section]: sheet }));
  const group = accountGroupFor(view);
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
    if (next !== "contact") { setNoteRequest(0); setFollowUpNote(null); }
    const previousFocus = document.activeElement;
    const focusWasInMenu = Boolean(previousFocus && moreMenu.current?.contains(previousFocus));
    if (moreMenu.current) moreMenu.current.open = false;
    setView(next);
    // Restore focus when a drill-down unmounts its initiating control or closes the menu.
    requestAnimationFrame(() => {
      if (anchor) {
        const target = document.getElementById(anchor) ?? document.getElementById(`group-panel-${accountGroupFor(next).id}`);
        if (target) {
          if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
          target.focus({ preventScroll: true });
          target.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
        }
      } else if (focusWasInMenu || (previousFocus && !previousFocus.isConnected)) document.getElementById(`group-${accountGroupFor(next).id}`)?.focus({ preventScroll: true });
    });
  };
  const goSheet = (section: SectionView, sheet: string, anchor?: string) => { selectSheet(section, sheet); go(section, anchor ?? `${section}-page-${sheet}`); };
  const goPayment = (sheet: PaymentSheet) => { setPaymentSheet(sheet); go("promises", `payment-page-${sheet}`); };
  const addNote = () => { setNoteRequest(v => v + 1); goSheet("contact", "activity"); };
  const openFollowUp = (note?: AccountActivity) => { setFollowUpNote(note ?? null); goSheet("contact", "follow-up"); };
  const next = u.insight?.next;
  const guidance = next ? guidanceDestination(next.action, { callBlocked, textBlocked, contactHold, hasPhone: Boolean(phone), frozen }) : null;
  const score = u.insight?.score ?? null;
  const financialContext = new URLSearchParams();
  if (nav.continuation?.queue) financialContext.set("queue", nav.continuation.queue);
  if (nav.backLabel === "Back to report") financialContext.set("reportReturn", nav.backHref);
  const financialHref = `/collections/accounts/${encodeURIComponent(a.id)}/financial-documents${financialContext.size ? `?${financialContext}` : ""}`;
  const libraryHref = `/collections/accounts/${encodeURIComponent(a.id)}/document-library${financialContext.size ? `?${financialContext}` : ""}`;

  const workbook = (section: SectionView, title: string, pages: Record<string, ReactNode>, visibleSheets: readonly (readonly [string, string])[] = SECTION_SHEETS[section]) => (
    <AccountWorkbook id={section} title={title} sheets={visibleSheets} selected={sectionSheetFrom(section, sheets[section])} onSelect={key => { if (section === "contact") setFollowUpNote(null); selectSheet(section, key); }} pages={pages} />
  );
  const recentNotes:TimelineItem[]=d.timeline.filter((t:TimelineItem)=>t.kind==="note"&&!t.important).slice(0,3);
  const panels: Record<AccountView, ReactNode> = {
    overview: (
      <>
        <div className={wb.overview}>
          <div>
            <MoneyPanel d={d} paymentFacts={<><div><dt>Last documented local payment</dt><dd>{formatDay(l.contract ? l.paymentPerformance?.recordedPayments?.lastDate : null)}</dd></div><div><dt>Referenced local payments (net of reversals)</dt><dd>{formatCents(l.contract ? l.paymentPerformance?.recordedPayments?.netCents : null)}</dd></div><div><dt>Lifetime total paid</dt><dd>Not verified</dd></div><div><dt>Payoff</dt><dd>Not verified</dd></div></>} paymentActions={<div className={styles.actions}><Link href={`${financialHref}${financialHref.includes("?") ? "&" : "?"}sheet=payments`}>Review payment evidence</Link><Link href={`${financialHref}${financialHref.includes("?") ? "&" : "?"}sheet=payoff`}>Payoff review</Link><button type="button" className={styles.linkButton} onClick={() => goSheet("ledger", l.contract ? "schedule" : "contract")}>Payment schedule</button></div>} />
            <section className={styles.panel}><div className={wb.panelHeader}><h2>Payment behavior</h2><button type="button" className={styles.linkButton} onClick={()=>go("performance")}>View performance</button></div><p className={styles.muted}>{l.contract && l.paymentPerformance?.timing ? "Recorded local schedule analytics, payment timing and history." : "Insufficient verified payment history."}</p></section>
            <details className={wb.overviewDisclosure}><summary>Recent payment evidence</summary><AccountPaymentEvidence ledger={l} reports={d.reportedPayments} financialHref={financialHref} libraryHref={libraryHref} onLedger={() => goSheet("ledger", l.contract ? "entries" : "contract")} onReports={() => goPayment("payment")} /></details>
            <details className={wb.overviewDisclosure}><summary>Local servicing contract</summary><section className={styles.panel} aria-labelledby="servicing-terms-h">
              <h2 id="servicing-terms-h">Local servicing contract</h2>
              {l.contract ? <>
                <dl className={styles.accountFacts}>
                  <div><dt>Calculation</dt><dd>{label(l.contract.calcMethod)}</dd></div>
                  <div><dt>Original payments</dt><dd>{l.contract.numberOfPayments}</dd></div>
                  <div><dt>Unpaid installments</dt><dd>{l.state.installments.filter(i => i.paidCents < i.amountCents).length}</dd></div>
                  <div><dt>Final scheduled date</dt><dd>{formatDay(l.state.installments.at(-1)?.dueDate)}</dd></div>
                  <div><dt>Frequency</dt><dd>{label(l.contract.frequency)}</dd></div>
                  <div><dt>Contract payment</dt><dd>{formatCents(l.contract.paymentAmountCents)}</dd></div>
                  <div><dt>APR</dt><dd>{l.contract.aprBasisPoints == null ? "Not on file" : `${(l.contract.aprBasisPoints / 100).toFixed(2)}%`}</dd></div>
                  <div><dt>Schedule</dt><dd>{l.scheduleVersion == null ? "Not on file" : `Version ${l.scheduleVersion}`}</dd></div>
                </dl>
                <p className={styles.muted}>Verify recorded terms against the signed agreement and reconcile historical entries before relying on the calculated balance.</p>
              </> : <p className={styles.muted}>No servicing contract recorded. {l.canPost ? "Record signed terms to unlock the payment schedule, ledger and contract-backed reports." : "Ask the Collections manager to record the signed terms."}</p>}
              <button type="button" className={l.contract ? styles.linkButton : styles.primary} onClick={() => goSheet("ledger", "contract")}>{l.contract ? "Review servicing contract" : l.canPost ? "Set up servicing contract" : "Review contract requirements"}</button>
            </section></details>
          </div>
          <div>
            {recentNotes.length>0&&<section className={styles.panel} aria-label="Recent notes"><div className={wb.panelHeader}><h2>Recent notes</h2><button type="button" className={styles.linkButton} onClick={()=>goSheet("contact","activity")}>All notes</button></div><ol className={wb.activityList}>{recentNotes.map(n=><li key={n.id}><small>{formatWhen(n.at)} · {n.by??"Staff"} · {n.title}</small><p className={wb.activityPreview}>{n.detail}</p></li>)}</ol></section>}
            {d.importantNotes?.length ? <section className={styles.panel} aria-label="Important notes"><h2>Important notes</h2><ol className={wb.activityList}>{d.importantNotes.map((n: { id: string; at: string; detail: string; by: string; corrected?: boolean }) => <li key={n.id}><small>{formatWhen(n.at)} · {n.by}{n.corrected ? " · Corrected; see newer note" : ""}</small><p>{n.detail}</p></li>)}</ol><button type="button" className={styles.linkButton} onClick={() => goSheet("contact", "activity")}>Review notes</button></section> : null}
            <section className={styles.panel} aria-labelledby="conditions-h">
              <h2 id="conditions-h">Account conditions</h2>
              <ul className={wb.conditions}>
                {d.activeFlags.length ? <li><strong>{d.activeFlags.length} active restriction(s) / flag(s)</strong><button type="button" className={styles.linkButton} onClick={() => goSheet("details", "flags")}>Review</button></li> : null}
                {!d.customer ? <li><strong>Customer identity not linked</strong><button type="button" className={styles.linkButton} onClick={() => goSheet("details", "link")}>Verify link</button></li> : null}
                {!a.primaryPhone && !a.primaryEmail ? <li><strong>No account contact details</strong><button type="button" className={styles.linkButton} onClick={() => goSheet("details", "details")}>Review</button></li> : null}
                <li><strong>Insurance evidence</strong><button type="button" className={styles.linkButton} onClick={() => goSheet("insurance", "policy")}>{label(d.insurance?.effectiveStatus ?? d.insurance?.status ?? "Not on file")}</button></li>
                <li><strong>Servicing readiness</strong><button type="button" className={styles.linkButton} onClick={() => goSheet("ledger", "contract")}>{!l.contract ? "Contract required" : l.state.warnings.length ? "Exceptions need review" : "Review ledger"}</button></li>
              </ul>
            </section>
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
        <div className={wb.ledgerSummary}><ServicingLedgerSummary ledger={l} onOpen={() => goSheet("ledger", "contract")} /></div>
        <section className={styles.panel} aria-labelledby="recent-h">
          <h2 id="recent-h">Recent activity</h2>
          {d.timeline.length ? (
            <div className={styles.tableWrap}><table className={styles.table}>
              <thead><tr><th scope="col">When</th><th scope="col">Activity</th><th scope="col">By</th></tr></thead>
              <tbody>{d.timeline.slice(0, 6).map((t: { id: string; at: string; title: string; detail?: string; by?: string | null }) => <tr key={t.id}><td><time dateTime={t.at}>{formatWhen(t.at)}</time></td><td>{t.title}{t.detail && <div className={wb.activityPreview}>{t.detail}</div>}</td><td>{t.by ?? "-"}</td></tr>)}</tbody>
            </table></div>
          ) : <p className={styles.muted}>Nothing has happened on this account yet.</p>}
          {d.timeline.length > 0 ? <button type="button" className={styles.linkButton} onClick={() => go("history")}>See full history</button> : null}
        </section>
      </>
    ),
    contact: workbook("contact", "Contact and texts", {
      activity: <CollectionsActivity accountId={a.id} canWrite={Boolean(d.permissions.canLogActivity)} active={view === "contact" && sectionSheetFrom("contact", sheets.contact) === "activity"} noteRequest={noteRequest} onFollowUp={openFollowUp} />,
      log: <LogContactPanel key={logChannel + ":" + callRequest} d={d} initialChannel={logChannel || "CALL_OUT"} continuation={nav.continuation} />,
      message: <MessagesPanel d={d} part="message" />,
      "follow-up": <FollowUpPanel d={d} note={followUpNote} onNoteLinked={() => setFollowUpNote(null)} />,
      consent: <MessagesPanel d={d} part="consent" />,
      "contact-history": <Timeline d={{ ...d, timeline: d.timeline.filter((t: { kind: string }) => ["contact", "message-out", "message-in"].includes(t.kind)) }} />
    }),
    promises: <PromisesPanel d={d} sheet={paymentSheet} onSheetChange={setPaymentSheet} extensions={<ExtensionsAndFeesPanel d={d} u={u} />} ledger={l} onSetup={() => goSheet("ledger", "contract")} />,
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
    performance: <AccountPerformancePanel accountId={a.id} lastPayment={l.lastPayment} lastPaymentAsOf={l.lastPaymentAsOf} />,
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
      <div className={wb.command}>
      <header className={wb.commandIdentity}>
        <div><h1>{d.customer?.displayName ?? a.buyerNameRaw}</h1>
          <p>{[accountRefs(a), a.accountType === "BHPH" ? "BHPH" : "Lease-to-own", a.vehicleDescriptionRaw ?? "Vehicle not listed"].filter(Boolean).join(" · ")}</p></div>
      <div className={wb.contextLine}>
        <Link href={nav.backHref}>← {nav.backLabel ?? "Back to queue"}</Link>
        {nav.position ? (
          <span className={styles.actions}>
            <span className={styles.muted}>{nav.position} of {nav.total} in this queue</span>
            {nav.prevHref ? <Link className={styles.button} href={nav.prevHref} aria-label="Previous account">↑ Previous</Link> : null}
            {nav.nextHref ? <Link className={`${styles.button} ${styles.primary}`} href={nav.nextHref} aria-label="Next account">Next account ↓</Link> : null}
          </span>
        ) : nav.scoped ? <span className={styles.muted}>No longer matches this queue. Return to the filtered list to continue.</span> : null}
      </div>

      </header>
      {frozen ? <p className={styles.freeze} role="alert">Bankruptcy freeze: no texts, emails, starter disables, repossession steps or letters. Review with your bankruptcy attorney before doing anything.</p> : null}
      {d.activeFlags.length ? <div className={wb.restrictions} role="region" aria-label="Account flags and restrictions">
        <strong>Flags / restrictions</strong>
        {d.activeFlags.map((f: { id: string; type: string; scope: string | null }) => <span key={f.id} className={`${styles.badge} ${f.type === "BANKRUPTCY" ? styles.badgePurple : styles.badgeWarn}`}>{label(f.type)}{f.scope ? `: ${label(f.scope)}` : ""}</span>)}
        <button type="button" className={styles.linkButton} onClick={() => goSheet("details", "flags")}>Review flags</button>
      </div> : null}
      {a.missingFromImportAt ? <p className={styles.warning}>This account wasn&apos;t in the latest account import. <button type="button" className={styles.linkButton} onClick={() => goSheet("details", "account")}>Confirm whether it was paid off, closed, or is still active</button>.</p> : null}

      <AccountSummary d={d} ledger={l} onOpenLedger={() => goSheet("ledger", "contract")} onOpenPayment={id => goSheet("ledger", "entries", `ledger-entry-${id}`)} />
      {claim.feedback}
      <div className={`${styles.actionBar} ${wb.actions}`} role="group" aria-label="Account actions">
        {d.permissions.canClaim ? <button type="button" disabled={claim.busy} onClick={() => { void claim.run("CLAIM_ACCOUNT", {}); }}>Claim account</button> : null}
        {phone && !callBlocked ? <a className={`${styles.button} ${styles.primary}`} href={`tel:${phone}`} onClick={() => { setLogChannel("CALL_OUT"); setCallRequest(n => n + 1); goSheet("contact", "log", "log"); }}>Call</a> : null}
        {!textBlocked ? <button type="button" onClick={() => goSheet("contact", "message", "message")}>Text</button> : null}
        <button type="button" onClick={() => { setLogChannel("CALL_OUT"); goSheet("contact", "log", "log"); }}>Log contact</button>
        {d.permissions.canLogActivity ? <button type="button" onClick={addNote}>Add note</button> : null}
        {!frozen ? <button type="button" onClick={() => goPayment("promise")}>Add promise</button> : null}
        <button type="button" className={!phone || callBlocked ? styles.primary : undefined} onClick={() => goPayment("payment")}>Record payment</button>
        <button type="button" onClick={() => openFollowUp()}>Follow-up</button>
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

      </div>
      <div className={wb.layout}>
        <aside className={wb.sidebar} aria-label="Customer and vehicle">
          <button type="button" className={wb.customerToggle} aria-expanded={customerExpanded} aria-controls="account-customer-details" onClick={() => setCustomerExpanded(value => !value)}>
            <span>Customer &amp; vehicle details</span><span aria-hidden="true">{customerExpanded ? "−" : "+"}</span>
          </button>
          <div id="account-customer-details" className={wb.customerDetails} data-expanded={customerExpanded}>
          <h2>Customer</h2>
          <dl>
            <dt>Mobile</dt><dd>{phone ? (callBlocked ? formatPhone(phone) : <a href={`tel:${phone}`}>{formatPhone(phone)}</a>) : documentedPhone ? <>{formatPhone(documentedPhone)} <small>(CRM — confirm before messaging)</small></> : "Not on file"}</dd>
            <dt>Email</dt><dd>{a.primaryEmail ?? (documentedEmail ? <>{documentedEmail} <small>(CRM — confirm before messaging)</small></> : "Not on file")}</dd>
            <dt>Language</dt><dd>{({ EN: "English", ES: "Spanish", SO: "Somali", SW: "Swahili" } as Record<string, string>)[a.preferredLanguage] ?? a.preferredLanguage}</dd>
            <dt>Texts</dt><dd>{textBlocked ? <span className={styles.reasonDanger}>{textStatus}</span> : textStatus}</dd>
            <dt>Collector</dt><dd>{collector}</dd>
            <dt>Last contact</dt><dd>{formatWhen(a.lastContactAt)}</dd>
            {d.customer ? <><dt>Customer record</dt><dd><span className={`${styles.chip} ${styles.chipGood}`}>Linked to CRM</span></dd></> : <><dt>Customer record</dt><dd><button type="button" className={styles.linkButton} onClick={() => goSheet("details", "link")}>Not linked: link now</button></dd></>}
          </dl>
          <div className={wb.customerActions}>
            {phone && !callBlocked && <a className={styles.button} href={`tel:${phone}`} onClick={() => { setLogChannel("CALL_OUT"); setCallRequest(n => n + 1); goSheet("contact", "log", "log"); }}>Call customer</a>}
            {!textBlocked && <button type="button" onClick={() => goSheet("contact", "message", "message")}>Send message</button>}
            <button type="button" onClick={() => goSheet("details", "details")}>Manage contact</button>
            {d.customer && <Link className={styles.button} href={`/crm-next/customers/${encodeURIComponent(d.customer.id)}`}>Open CRM customer</Link>}
            <Link className={styles.button} href={`${libraryHref}${libraryHref.includes("?") ? "&" : "?"}tab=exchange`}>Document requests / delivery</Link>
          </div>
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
          </div>
        </aside>

        <div style={{ minWidth: 0 }}>
          {next ? (
            <section className={wb.guidance} aria-label="Do this next">
              <div>
                <small>Recommended next action</small>
                <div style={{ fontWeight: 750, fontSize: 15 }}>{guidance?.blockedReason ? guidance.label : next.action === "Nothing needed today" ? "No collection action required today" : next.action}</div>
                <div className={styles.callSub}>{guidance?.blockedReason ?? (next.action === "Nothing needed today" ? "Review account setup exceptions separately." : next.reason)}</div>
                {u.insight?.factors.length ? <details><summary>Risk evidence</summary>
                  <ul className={styles.timeline}>{u.insight.factors.map(f => <li key={f.key}><strong>+{f.points}</strong> {f.label}: {f.detail}</li>)}</ul>
                  <small>Rule-based guidance only; verify evidence before decisions.</small>
                </details> : null}
              </div>
              {guidance ? <button type="button" className={styles.linkButton} onClick={() => {
                if (guidance.view === "overview") go("overview", guidance.anchor);
                else if (guidance.view === "promises") goPayment(guidance.sheet);
                else goSheet(guidance.view, guidance.sheet);
              }}>{guidance.label}</button> : null}
              {next.action === "Nothing needed today" && <span className={`${styles.chip} ${styles.chipGood}`}>Routine</span>}
              {score !== null ? (
                <div>
                  <small>Risk</small>
                  <div className={`${styles.riskBig} ${score >= 60 ? styles.riskHigh : score >= 30 ? styles.riskMid : styles.riskLow}`}>{score}</div>
                </div>
              ) : null}
            </section>
          ) : null}

          <div role="tablist" aria-label="Account sections" className={wb.nav}>
            {ACCOUNT_GROUPS.map((item, index) => (
              <button key={item.id} type="button" role="tab" id={`group-${item.id}`} aria-selected={group.id === item.id} aria-controls={`group-panel-${item.id}`} tabIndex={group.id === item.id ? 0 : -1} onClick={() => go(group.id === item.id ? view : item.views[0])} onKeyDown={event => {
                const length = ACCOUNT_GROUPS.length;
                const nextIndex = event.key === "ArrowRight" ? (index + 1) % length : event.key === "ArrowLeft" ? (index + length - 1) % length : event.key === "Home" ? 0 : event.key === "End" ? length - 1 : -1;
                if (nextIndex < 0) return;
                event.preventDefault();
                const nextGroup = ACCOUNT_GROUPS[nextIndex];
                go(nextGroup.views[0]);
                document.getElementById(`group-${nextGroup.id}`)?.focus();
              }}>{item.title}</button>
            ))}
          </div>
          <InTabContext.Provider value={true}>
            {ACCOUNT_GROUPS.map(item => <div key={item.id} role="tabpanel" id={`group-panel-${item.id}`} aria-labelledby={`group-${item.id}`} hidden={group.id !== item.id} className={styles.tabPanel}>
              {group.id === item.id && <>
                {item.views.length > 1 && <div role="group" aria-label={`${item.title} views`} className={wb.subnav}>
                  {item.views.map(key => <button type="button" key={key} aria-pressed={view === key} onClick={() => go(key)}>{ACCOUNT_VIEWS.find(([value]) => value === key)?.[1]}</button>)}
                </div>}
                <div key={view}>{panels[view]}</div>
              </>}
            </div>)}
          </InTabContext.Provider>
        </div>
      </div>
    </div>
  );
}
