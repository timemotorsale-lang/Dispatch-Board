"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties, FormEvent, ReactNode } from "react";
import { BookOpen, CalendarCheck, ChartNoAxesColumn, ChevronDown, LayoutDashboard, Landmark, Menu, ShoppingCart, CreditCard, ArrowDownToLine, ReceiptText, ArrowLeftRight, ArrowRight } from "lucide-react";
import type { AccountingAccount, AccountingAllocation, AccountingBatch, AccountingRow, AccountingView } from "@/lib/accounting-console/types";
import { allocationSuggestion, reconciliation, suggestedMatches } from "@/lib/accounting-console/reconcile";
import { financialInstitutions, type FinancialInstitution } from "@/lib/accounting-console/bank-institutions";
import { linkedTransferRows } from "@/lib/accounting-console/internal-transfers";
import { TransferWorkbench } from "./transfer-workbench";
import { historicalReview, historicalStart } from "@/lib/accounting-console/historical-close";
import { closeMonthRange, monthlyCloseQueue, signedMonthBalances } from "@/lib/accounting-console/month-close";
import styles from "./accounting-console.module.css";
import { ShadowLedger } from "./shadow-ledger";
import { Transactions } from "./transactions";
import { shadowAccounts } from "@/lib/accounting-console/shadow-journal";
import { latestBankStatements } from "@/lib/accounting-console/bank-account-worklist";
import { BankAccountWorklist } from "./bank-account-worklist";
import { closeAccountNext, closeReviewTasks, guidedCloseStatus } from "@/lib/accounting-console/guided-close";
import { GuidedCloseChecklist } from "./guided-close-checklist";
import { SalesAndPayments } from "./sales-and-payments";
import { ReviewAssistant } from "./review-assistant";
import { ReceiptInbox, SourceReceipts } from "./receipt-inbox";
import { BillsWorkbench, InventoryPurchases, PurchaseCatalog, PurchaseVendors } from "./purchases";

const endpoint = "/api/accounting-console";
const compactNavigation = "(max-width: 760px)";
const readCompactNavigation = () => window.matchMedia(compactNavigation).matches;
function subscribeCompactNavigation(listener: () => void) {
  const query = window.matchMedia(compactNavigation);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
const serverCompactNavigation = () => false;
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (cents: number) => usd.format(cents / 100);
const dollars = (cents: number) => (cents / 100).toFixed(2);
const word = (value: string) => value.toLowerCase().replaceAll("_", " ");
const timestamp = (value: string) => new Date(value).toLocaleString();
const range = (batch: Pick<AccountingBatch, "from" | "to">) => `${batch.from} – ${batch.to}`;
const batchKinds = { BANK: "Bank statement", WAVE: "Wave ledger", PROCESSOR: "Processor activity", TEST_FEED: "Test feed file" };
const pageLabels = {
  status: "Overview", transactions: "Transactions", chart: "Chart of accounts", accounts: "Bank & card accounts", reconcile: "Reconcile accounts", allocations: "Allocations", transfers: "Transfers",
  close: "Account sign-off", month: "Month-end", vendors: "Vendor balances", ledger: "Journal entries",
  "sales-balances": "Invoices & balances", "sales-payments": "Payments & refunds", "sales-funding": "Funding & payouts", receipts: "Receipt inbox",
  bills: "Bills", "purchase-vendors": "Vendors", "purchase-items": "Purchase items", "inventory-purchases": "Inventory purchases",
  integrations: "Import statements", "vendor-journals": "Vendor invoice journals", locks: "Period locks",
  trial: "Trial balance", position: "Balance sheet preview", profit: "Profit & loss preview",
} as const;
type Tab = keyof typeof pageLabels;
const categories = [
  { id: "journals", label: "Accounting", icon: BookOpen, items: ["transactions", "receipts", "ledger", "chart"] },
  { id: "banking", label: "Banking", icon: Landmark, items: ["accounts", "integrations", "reconcile", "transfers", "allocations"] },
  { id: "vendors", label: "Purchases", icon: ShoppingCart, items: ["inventory-purchases", "bills", "purchase-vendors", "purchase-items", "vendors", "vendor-journals"] },
  { id: "sales", label: "Sales & Payments", icon: CreditCard, items: ["sales-balances", "sales-payments", "sales-funding"] },
  { id: "closing", label: "Close Center", icon: CalendarCheck, items: ["month", "close", "locks"] },
  { id: "reports", label: "Reports", icon: ChartNoAxesColumn, items: ["trial", "position", "profit"] },
] as const satisfies readonly { id: string; label: string; icon: typeof Landmark; items: readonly Tab[] }[];
type Category = typeof categories[number]["id"];
const categoryFor = (tab: Tab) => categories.find(category => category.items.some(item => item === tab))?.id ?? null;
const shadowModes = { ledger: "journal", "vendor-journals": "vendor", locks: "locks", trial: "trial", position: "position", profit: "profit" } as const;
function shadowMode(tab: Tab) {
  return Object.hasOwn(shadowModes, tab) ? shadowModes[tab as keyof typeof shadowModes] : null;
}
type MonthItem = ReturnType<typeof monthlyCloseQueue>[number];
const preferenceKey = "accounting-console-month-view";
type Preference = { category?: Category | null; month?: string; account?: string; tab?: Tab; guided?: boolean; bankId?: string; waveId?: string; closeReturn?: string };
function readPreference(): Preference {
  try { return JSON.parse(sessionStorage.getItem(preferenceKey) ?? "{}") ?? {}; } catch { return {}; }
}
type Preview = { rows: { date: string; description: string; cents: number; sourceKey: string | null }[]; errors: string[]; duplicates: number; totalRows?: number; ignored?: number };
type Intent = { action: string } & Record<string, unknown>;
type Result = AccountingView | { preview: Preview; revision: number } | { state: AccountingView; csv: string; exportId: string };
type Run = (intent: Intent, feedback?: string) => Promise<Result | null>;

function readError(data: unknown, fallback: string): string {
  if (data && typeof data === "object") {
    if ("error" in data && typeof data.error === "string") return data.error;
    if ("message" in data && typeof data.message === "string") return data.message;
  }
  return fallback;
}

function download(csv: string, name: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Panel({ title, kicker, description, action, children }: {
  title: string;
  kicker?: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return <section className={styles.panel} aria-labelledby={id}>
    <header className={styles.panelHead}>
      <div>
        {kicker && <span className={styles.kicker}>{kicker}</span>}
        <h2 id={id}>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {action}
    </header>
    {children}
  </section>;
}

function Button({ children, onClick, disabled, primary = false, submit = false }: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  primary?: boolean;
  submit?: boolean;
}) {
  return <button type={submit ? "submit" : "button"} className={primary ? styles.primary : styles.button} onClick={onClick} disabled={disabled}>{children}</button>;
}

function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "good" | "warn" }) {
  return <span className={styles.badge} data-tone={tone}>{children}</span>;
}

function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className={styles.empty}><p>{children}</p>{action}</div>;
}

function BatchPicker({ batches, bank, wave, setBank, setWave }: {
  batches: AccountingBatch[];
  bank?: AccountingBatch;
  wave?: AccountingBatch;
  setBank: (value: string) => void;
  setWave: (value: string) => void;
}) {
  return <div className={styles.formGrid}>
    <label>Bank statement
      <select value={bank?.id ?? ""} onChange={event => setBank(event.target.value)}>
        <option value="" disabled>Select a bank statement</option>
        {batches.filter(batch => batch.kind === "BANK").map(batch => <option key={batch.id} value={batch.id}>{batch.label} · {range(batch)}</option>)}
      </select>
    </label>
    <label>Wave ledger
      <select value={wave?.id ?? ""} onChange={event => setWave(event.target.value)}>
        <option value="" disabled>Select a Wave ledger</option>
        {batches.filter(batch => batch.kind === "WAVE").map(batch => <option key={batch.id} value={batch.id}>{batch.label} · {range(batch)}</option>)}
      </select>
    </label>
  </div>;
}

export function AccountingConsole({ canReview, canManage }: { canReview: boolean; canManage: boolean }) {
  const [view, setView] = useState<AccountingView | null>(null);
  const compact = useSyncExternalStore(subscribeCompactNavigation, readCompactNavigation, serverCompactNavigation);
  const [navigationChoice, setNavigationChoice] = useState<{ desktop?: boolean; compact?: boolean }>({});
  const navigationOpen = compact ? navigationChoice.compact ?? false : navigationChoice.desktop ?? true;
  const navigationId = useId();
  const navigationButton = useRef<HTMLButtonElement>(null);
  const scrollNav = useRef<HTMLElement>(null);
  const scrollItems = useRef<HTMLDivElement>(null);
  const [navScroll, setNavScroll] = useState({ top: 0, max: 0, thumb: 0 });
  function syncNavScroll(nav: HTMLElement) {
    const max = Math.max(0, nav.scrollHeight - nav.clientHeight);
    const top = Math.max(0, Math.min(max, Math.round(nav.scrollTop)));
    const track = Math.max(0, nav.clientHeight - 13);
    const proportionalThumb = Math.round(track * nav.clientHeight / Math.max(1, nav.scrollHeight));
    const thumb = Math.min(68, Math.floor(track * 0.45), Math.max(34, proportionalThumb));
    setNavScroll(previous => previous.top === top && previous.max === max && previous.thumb === thumb ? previous : { top, max, thumb });
  }
  const hasNavigation = view !== null;
  useEffect(() => {
    const nav = scrollNav.current, items = scrollItems.current;
    if (!hasNavigation || !nav || !items) return;
    const observer = new ResizeObserver(() => syncNavScroll(nav));
    observer.observe(nav);
    observer.observe(items);
    return () => observer.disconnect();
  }, [hasNavigation]);
  const [railLabel, setRailLabel] = useState<{ text: string; y: number } | null>(null);
  function showRailLabel(button: HTMLButtonElement, text: string) {
    if (navigationOpen) return;
    const frame = button.closest("[data-accounting-navigation]");
    if (!frame) return;
    const bounds = button.getBoundingClientRect();
    setRailLabel({ text, y: bounds.top + bounds.height / 2 - frame.getBoundingClientRect().top });
  }
  function railLabelEvents(label: string) {
    return {
      onPointerEnter: (event: React.PointerEvent<HTMLButtonElement>) => {
        if (event.pointerType !== "touch") showRailLabel(event.currentTarget, label);
      },
      onFocus: (event: React.FocusEvent<HTMLButtonElement>) => {
        if (event.currentTarget.matches(":focus-visible")) showRailLabel(event.currentTarget, label);
      },
      onBlur: () => setRailLabel(null),
    };
  }
  useEffect(() => {
    if (!railLabel) return;
    function dismissLabel(event: KeyboardEvent) {
      if (event.key === "Escape") setRailLabel(null);
    }
    window.addEventListener("keydown", dismissLabel);
    return () => window.removeEventListener("keydown", dismissLabel);
  }, [railLabel]);
  function setNavigationOpen(open: boolean) {
    setRailLabel(null);
    setNavigationChoice(previous => ({ ...previous, [compact ? "compact" : "desktop"]: open }));
  }
  const [tab, setTab] = useState<Tab | null>(() => {
    const saved = readPreference().tab;
    return saved && Object.hasOwn(pageLabels, saved) ? saved : null;
  });
  const [categoryChoice, setCategoryChoice] = useState<Category | null | undefined>(() => {
    const saved = readPreference().category;
    return saved === null || categories.some(group => group.id === saved) ? saved : undefined;
  });
  const [accountId, setAccountId] = useState(() => readPreference().account ?? "");
  const [month, setMonth] = useState(() => readPreference().month ?? "");
  const [closeReturn, setCloseReturn] = useState(() => readPreference().closeReturn ?? "");
  const [guided, setGuided] = useState(() => readPreference().guided === true);
  const [showOpening, setShowOpening] = useState(false);
  const [bankId, setBank] = useState(() => readPreference().bankId ?? "");
  const [waveId, setWave] = useState(() => readPreference().waveId ?? "");
  useEffect(() => {
    try { sessionStorage.setItem(preferenceKey, JSON.stringify({ category: categoryChoice, month, account: accountId, tab, guided, bankId, waveId, closeReturn })); } catch { /* session storage is optional */ }
  }, [categoryChoice, month, accountId, tab, guided, bankId, waveId, closeReturn]);
  const [pending, setPending] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const busy = useRef(false);

  const load = useCallback(async (signal?: AbortSignal): Promise<AccountingView> => {
    const response = await fetch(endpoint, { cache: "no-store", signal });
    const data = await response.json();
    if (!response.ok) throw new Error(readError(data, "The accounting workspace could not be loaded."));
    return data as AccountingView;
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).then(data => {
      if (!controller.signal.aborted) setView(data);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setNotice({ error: true, text: error instanceof Error ? error.message : "Could not load the workspace." });
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [load]);

  async function refresh() {
    if (busy.current) return;
    busy.current = true;
    setPending("REFRESH");
    setNotice(null);
    try {
      setView(await load());
    } catch (error) {
      setNotice({ error: true, text: error instanceof Error ? error.message : "Could not refresh the workspace." });
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  const run: Run = async (intent, feedback) => {
    if (!view || busy.current) return null;
    busy.current = true;
    setPending(intent.action);
    setNotice(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...intent, revision: view.revision }),
      });
      const data: unknown = await response.json();
      if (!response.ok) {
        const message = readError(data, "The request could not be completed.");
        if (response.status === 409 && /another update/i.test(message)) {
          const refreshed = await load().then(data => { setView(data); return true; }, () => false);
          throw new Error(`${message} ${refreshed ? "The latest records are loaded. Review them before trying again." : "Refresh the workspace before trying again."}`);
        }
        throw new Error(message);
      }
      const result = data as Result;
      if ("state" in result) setView(result.state);
      else if (!("preview" in result)) {
        setView(result);
        if (intent.action === "ADD_ACCOUNT") {
          const added = result.accounts.find(candidate => !view.accounts.some(previous => previous.id === candidate.id));
          if (added) { setAccountId(added.id); setGuided(false); setBank(""); setWave(""); }
        }
      }
      else if (result.revision !== view.revision) setView(await load());
      if (feedback) setNotice({ error: false, text: feedback });
      return result;
    } catch (error) {
      setNotice({ error: true, text: error instanceof Error ? error.message : "The request could not be completed." });
      return null;
    } finally {
      busy.current = false;
      setPending(null);
    }
  };

  const account = view?.accounts.find(item => item.id === accountId) ?? view?.accounts[0];
  const current = tab ?? "status";
  const currentCategory = categoryFor(current);
  const showWorkingAccount = current === "integrations" || current === "reconcile" || current === "allocations" || current === "close";
  const expandedCategory = categoryChoice === undefined ? currentCategory : categoryChoice;
  const mode = shadowMode(current);
  const [journalId, setJournalId] = useState<string>();
  function navigate(destination: Tab) {
    setJournalId(undefined);
    setTab(destination);
    setCategoryChoice(categoryFor(destination));
    setShowOpening(false);
    setNotice(null);
  }
  function openAccountPeriod(id: string, period: string, destination: Tab, opening = false) {
    setAccountId(id);
    setMonth(period);
    setGuided(true);
    setBank("");
    setWave("");
    navigate(destination);
    if (opening) setShowOpening(true);
  }
  function chooseSidebarPage(destination: Tab) {
    setCloseReturn("");
    setRailLabel(null);
    navigate(destination);
    if (compact) {
      setNavigationOpen(false);
      navigationButton.current?.focus();
    }
  }
  const resumedTarget = useMemo(() => view && guided && month ? monthlyCloseQueue(view, month).find(item => item.account.id === accountId) : undefined, [view, guided, month, accountId]);
  const target = resumedTarget ?? null;
  const batches = (view?.batches ?? []).filter(batch => batch.accountId === account?.id).slice().sort((a, b) => b.to.localeCompare(a.to) || b.at.localeCompare(a.at));
  const rows = (view?.rows ?? []).filter(row => row.accountId === account?.id);
  const pickerBatches = guided ? batches.filter(batch => batch.from === target?.from && batch.to === target?.to) : batches;
  const preferredBank = bankId || target?.bankId;
  const preferredWave = waveId || target?.waveId;
  const bank = preferredBank ? pickerBatches.find(batch => batch.id === preferredBank && batch.kind === "BANK")
    : !guided ? pickerBatches.find(batch => batch.kind === "BANK") : undefined;
  const wave = preferredWave ? pickerBatches.find(batch => batch.id === preferredWave && batch.kind === "WAVE")
    : pickerBatches.find(batch => batch.kind === "WAVE" && batch.from === bank?.from && batch.to === bank?.to)
      ?? (!guided && !bankId ? pickerBatches.find(batch => batch.kind === "WAVE") : undefined);
  const balance = view && bank && wave ? reconciliation(view, bank.id, wave.id) : null;
  const disabled = pending !== null;
  const pickers = <BatchPicker batches={pickerBatches} bank={bank} wave={wave} setBank={value => { setBank(value); setWave(""); }} setWave={value => { setBank(bank?.id ?? ""); setWave(value); }} />;
  const closeAsOf = closeReturn ? closeMonthRange(closeReturn)?.to : undefined;
  const openImport = <Button onClick={() => navigate("integrations")}>Go to imports</Button>;

  return <div className={styles.console}>
    <header className={styles.hero}>
      <div className={styles.heroStart}>
        <div>
          <div className={styles.heroKicker}>Time Motor Sales · Accounting preview</div>
          <h1>Accounting Console</h1>
          <p>See what’s due, review statement balances, and get back to work.</p>
        </div>
      </div>
      {view && <Button onClick={() => void refresh()} disabled={disabled}>Refresh data</Button>}
    </header>

    {loading && <p className={styles.notice} role="status">Loading accounting records…</p>}
    {notice && <p className={`${styles.notice} ${styles.feedback}`} data-error={notice.error} role={notice.error ? "alert" : "status"}>{notice.text}</p>}
    {pending && <span className={styles.srOnly} role="status">{pending === "REFRESH" ? "Refreshing records…" : "Working on your request…"}</span>}
    {!view && !loading && <div><Button onClick={() => void refresh()} disabled={disabled}>Try again</Button></div>}

    {view && <div className={styles.consoleLayout} data-sidebar-open={navigationOpen}>
      <div className={styles.navigationFrame} data-accounting-navigation onPointerLeave={() => setRailLabel(null)}>
        <button type="button" className={styles.navigationToggle} ref={navigationButton}
          aria-controls={navigationId} aria-expanded={navigationOpen} aria-label="Toggle accounting sidebar"
          onPointerEnter={() => setRailLabel(null)} onClick={() => setNavigationOpen(!navigationOpen)}>
          <Menu size={20} aria-hidden="true" />
          {navigationOpen && <span>Collapse sidebar</span>}
        </button>
        <div className={styles.navigationScroller}>
        <nav id={navigationId} ref={scrollNav} aria-label="Accounting sections" className={styles.sectionNav}
          onScroll={event => {
            setRailLabel(null);
            syncNavScroll(event.currentTarget);
          }}
          onKeyDown={event => {
            if (event.key !== "Escape" || !navigationOpen) return;
            event.stopPropagation();
            setNavigationOpen(false);
            navigationButton.current?.focus({ preventScroll: true });
          }}>
          <div className={styles.navigationItems} ref={scrollItems}>
          <button type="button" className={styles.categoryButton} aria-label="Overview" aria-current={current === "status" ? "page" : undefined}
            {...railLabelEvents("Overview")} onClick={() => chooseSidebarPage("status")}>
            <LayoutDashboard size={20} aria-hidden="true" /> <span className={styles.navigationLabel}>Overview</span>
          </button>
          {categories.map(({ id, label, icon: Icon, items }) => {
            const expanded = navigationOpen && expandedCategory === id;
            const submenuId = navigationId + "-" + id;
            return <div key={id} className={styles.navigationGroup}>
              <button type="button" className={styles.categoryButton} aria-label={label} aria-expanded={expanded} aria-controls={submenuId}
                data-current-category={currentCategory === id || undefined} {...railLabelEvents(label)} onClick={() => {
                  if (!navigationOpen) {
                    setNavigationOpen(true);
                    setCategoryChoice(id);
                  } else setCategoryChoice(expanded ? null : id);
                }}>
                <Icon size={20} aria-hidden="true" /> <span className={styles.navigationLabel}>{label}</span>
                <ChevronDown size={16} className={styles.chevron} aria-hidden="true" />
              </button>
              <ul className={styles.submenu} id={submenuId} hidden={!expanded}>
                {items.map(item => <li key={item}>
                  <button type="button" aria-current={item === current ? "page" : undefined} onClick={() => chooseSidebarPage(item)}>{pageLabels[item]}</button>
                </li>)}
              </ul>
            </div>;
          })}
          </div>
        </nav>
        <span className={styles.navigationTrack} data-scrollbar-track data-scrollable={navScroll.max > 0 || undefined} aria-hidden="true" />
        {navScroll.max > 0 && <input className={styles.navigationScrollbar} type="range" aria-label="Scroll Accounting sections"
          aria-orientation="vertical" aria-controls={navigationId} min={0} max={navScroll.max} value={navScroll.top}
          style={{ "--ac-nav-thumb-size": navScroll.thumb + "px" } as CSSProperties}
          onChange={event => {
            const nav = scrollNav.current;
            if (nav) {
              nav.scrollTop = Number(event.currentTarget.value);
              syncNavScroll(nav);
            }
          }} />}
        </div>
        {!navigationOpen && railLabel && <span role="tooltip" className={styles.railTooltip} style={{ top: railLabel.y }}>{railLabel.text}</span>}
      </div>
      <div className={styles.consoleMain}>
      {closeReturn && current !== "month" && <div className={styles.controls}>
        <Button onClick={() => { setMonth(closeReturn); setCloseReturn(""); navigate("month"); }}>Back to close checklist</Button>
        <small>Working on {closeReturn}</small>
      </div>}
      {account && showWorkingAccount && <div className={styles.controls}>
        <strong>{pageLabels[current]}</strong>
        <label className={styles.accountPicker}>Working account
          <select value={account.id} onChange={event => { setAccountId(event.target.value); setGuided(false); setShowOpening(false); setBank(""); setWave(""); setNotice(null); }}>
            {view.accounts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
      </div>}
      <div className={styles.workspace} data-section={current} aria-busy={disabled}>
        {current === "accounts" ? <BankAccountWorklist view={view} selectedMonth={month} setMonth={setMonth} canManage={canManage} disabled={disabled}
          setup={() => { setGuided(false); setBank(""); setWave(""); navigate("integrations"); }}
          openRow={(row, period) => {
            if (row.destination === "accounts") {
              if (row.account.openedOn) setMonth(row.account.openedOn.slice(0, 7));
              return;
            }
            openAccountPeriod(row.account.id, period, row.destination === "opening" ? "integrations" : row.destination, row.destination === "opening");
          }}
          saveLabel={async (id, name, last4) => Boolean(await run({ action: "SET_ACCOUNT_LABEL", accountId: id, name, last4 }, "Account label saved."))}
        /> :
          current === "integrations" ? <Integrations key={`${account?.id}:${target?.from}:${target?.missingSource}`} monthTarget={target} showOpening={showOpening} view={view} account={account} batches={batches} canManage={canManage} canReview={canReview} disabled={disabled} run={run} /> :
          current === "status" ? <AccountingOverview view={view} navigate={destination => {
            setCloseReturn("");
            if (destination === "integrations") { setGuided(false); setBank(""); setWave(""); }
            navigate(destination);
          }} /> :
          current === "transfers" ? <TransferWorkbench view={view} canReview={canReview} disabled={disabled} mutate={async (action, fields, success) => Boolean(await run({ action, ...fields }, success))} /> :
          current === "transactions" ? <Transactions openJournal={id => { navigate("ledger"); setJournalId(id); }}
            openVendor={() => navigate("vendor-journals")} openBank={() => navigate("reconcile")}
            openTransfer={() => navigate("transfers")} openImport={() => navigate("integrations")} /> :
          current === "chart" ? <Panel title="Chart of accounts" description="Accounts used by the Accounting Console preview. This list is read-only.">
            <ul className={styles.lineList}>{Object.entries(shadowAccounts).map(([code, name]) => <li key={code}><strong>{code}</strong><span>{name}</span></li>)}</ul>
          </Panel> :
          current === "sales-balances" || current === "sales-payments" || current === "sales-funding" ?
            <SalesAndPayments key={current + closeReturn} mode={current} closeMonth={closeReturn || undefined} view={view}
              openBank={(id, period) => openAccountPeriod(id, period, "reconcile")} openImport={() => navigate("integrations")} /> :
          current === "receipts" ? <ReceiptInbox openBank={(id, period) => openAccountPeriod(id, period, "reconcile")} /> :
          current === "bills" ? <BillsWorkbench key={closeReturn} closeMonth={closeReturn || undefined} canManage={canManage} /> :
          current === "purchase-vendors" ? <PurchaseVendors /> :
          current === "purchase-items" ? <PurchaseCatalog /> :
          current === "inventory-purchases" ? <InventoryPurchases key={closeReturn} closeMonth={closeReturn || undefined} /> :
          current === "vendors" ? <VendorBalancesPanel view={view} /> :
          mode ? <ShadowLedger key={mode + (journalId ?? "") + (closeAsOf ?? "")} mode={mode} canReview={canReview} viewerId={view.viewerId ?? ""} journalId={journalId} initialAsOf={closeAsOf} showAll={() => setJournalId(undefined)} /> :
          current === "month" ? <MonthEnd view={view} month={month} setMonth={setMonth} canReview={canReview} disabled={disabled} run={run}
            onOpening={(accountId, period) => { setCloseReturn(period); openAccountPeriod(accountId, historicalStart, "integrations", true); }}
            onOpen={(item, destination = item.next) => {
              const period = item.to.slice(0, 7);
              setCloseReturn(period);
              openAccountPeriod(item.account.id, period, destination);
            }}
            onSetup={period => { setCloseReturn(period); setGuided(false); navigate("integrations"); }}
            onReport={(period, report) => { setCloseReturn(period); navigate(report); }}
            onSales={period => { setCloseReturn(period); navigate("sales-balances"); }}
            onPurchases={(period, destination) => { setCloseReturn(period); navigate(destination); }} /> :
          !account ? <Panel title="Choose a working account"><Empty action={openImport}>Set up a financial account in Integrations to start the pilot.</Empty></Panel> :
          current === "reconcile" ? <Reconcile key={`${account.id}:${bank?.id}:${wave?.id}`} view={view} account={account} rows={rows} bank={bank} wave={wave} balance={balance} pickers={pickers} disabled={disabled} run={run} openImport={openImport} /> :
          current === "allocations" ? <Allocations key={`${account.id}:${target?.from}:${target?.to}`} period={target} view={view} rows={rows} canReview={canReview} disabled={disabled} run={run} openImport={openImport} /> :
          <Close key={`${account.id}:${bank?.id}:${wave?.id}:${target?.overlapId}`} focusCloseId={target?.overlapId} view={view} account={account} bank={bank} wave={wave} balance={balance} pickers={pickers} canReview={canReview} disabled={disabled} run={run} openImport={openImport} openReconcile={<Button onClick={() => navigate("reconcile")}>Review reconciliation</Button>} openAllocations={<Button onClick={() => navigate("allocations")}>Review allocations</Button>} />}
      </div>
      </div>
    </div>}
  </div>;
}


type MappingKey = "date" | "description" | "amount" | "providerId" | "payoutId" | "gross" | "fee" | "account" | "net" | "debit" | "credit" | "status" | "replacesKey";
const mappingFields: [MappingKey, string][] = [
  ["date", "Date"], ["description", "Description"], ["amount", "Signed amount"], ["providerId", "Transaction ID"],
  ["payoutId", "Payout group"], ["net", "Net amount"], ["gross", "Gross amount"], ["fee", "Fee amount"], ["account", "Source account"],
  ["debit", "Debit"], ["credit", "Credit"], ["status", "Event status"], ["replacesKey", "Replaced transaction ID"],
];

function Integrations({ view, account, batches, canManage, canReview, disabled, run, monthTarget, showOpening }: {
  monthTarget: MonthItem | null; showOpening: boolean; view: AccountingView; account?: AccountingAccount; batches: AccountingBatch[]; canManage: boolean; canReview: boolean; disabled: boolean; run: Run;
}) {
  const [accountName, setAccountName] = useState("");
  const [institution, setInstitution] = useState<FinancialInstitution | "">(account?.institution ?? "");
  const [accountKind, setAccountKind] = useState<AccountingAccount["kind"]>("BANK");
  const [feed, setFeed] = useState<AccountingAccount["testFeed"] | "">("");
  const [kind, setKind] = useState<AccountingBatch["kind"]>(monthTarget?.missingSource ?? "BANK");
  const [openedOn, setOpenedOn] = useState(account?.openedOn ?? "");
  const starting = account?.backfillOpening;
  const [baselineDate, setBaselineDate] = useState(starting?.on ?? (account?.openedOn?.startsWith(historicalStart) ? account.openedOn : historicalStart + "-01"));
  const [baselineBank, setBaselineBank] = useState(starting ? dollars(starting.bankCents) : "");
  const [baselineWave, setBaselineWave] = useState(starting ? dollars(starting.waveCents) : "");
  const [baselineRef, setBaselineRef] = useState(starting?.reference ?? "");
  const [label, setLabel] = useState("");
  const dateRange = monthTarget;
  const [from, setFrom] = useState(dateRange?.from ?? "");
  const [to, setTo] = useState(dateRange?.to ?? "");
  const [opening, setOpening] = useState("");
  const [ending, setEnding] = useState("");
  const [csv, setCsv] = useState("");
  const [sourceAccount, setSourceAccount] = useState(account?.importProfiles?.[kind]?.sourceAccount ?? "");
  const [mapping, setMapping] = useState<Partial<Record<MappingKey, string>>>(account?.importProfiles?.[kind]?.mapping ?? {});
  const [preview, setPreview] = useState<{ value: Preview; key: string; revision: number } | null>(null);
  const [fileError, setFileError] = useState("");
  const [noHeader, setNoHeader] = useState(account?.importProfiles?.[kind]?.noHeader ?? false);
  const fileVersion = useRef(0);
  const inputId = useId();
  const balancesRequired = kind === "BANK" || kind === "WAVE";
  const body = {
    accountId: account?.id, kind, label: label.trim(), from, to, opening: balancesRequired ? opening.trim() : "",
    ending: balancesRequired ? ending.trim() : "", csv,
    mapping: Object.fromEntries(Object.entries(mapping).filter(([, name]) => name.trim()).map(([field, name]) => [field, name.trim()])),
    sourceAccount: sourceAccount.trim() || undefined, noHeader,
  };
  const previewKey = JSON.stringify(body);
  const currentPreview = preview?.key === previewKey && preview.revision === view.revision ? preview.value : null;
  const institutionDetails = account?.institution ? financialInstitutions[account.institution] : null;
  const feedValue = feed || account?.testFeed || "DISCONNECTED";
  const feedBlocked = kind === "TEST_FEED" && account?.testFeed !== "READY";
  const availableFields = mappingFields.filter(([field]) => {
    if (["net", "gross", "fee", "payoutId"].includes(field)) return kind === "PROCESSOR";
    if (["debit", "credit"].includes(field)) return balancesRequired;
    if (["status", "replacesKey"].includes(field)) return kind === "TEST_FEED";
    return true;
  });

  async function addAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await run({ action: "ADD_ACCOUNT", name: accountName.trim(), kind: accountKind }, "Financial account added.")) setAccountName("");
  }

  async function previewImport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPreview(null);
    const result = await run({ action: "PREVIEW_IMPORT", ...body });
    if (result && "preview" in result) setPreview({ value: result.preview, key: previewKey, revision: result.revision });
  }

  async function importFile() {
    if (!currentPreview || currentPreview.errors.length || feedBlocked) return;
    if (await run({ action: "IMPORT", ...body }, "Import saved. The records are ready to review.")) {
      setPreview(null);
      setCsv("");
      setLabel("");
    }
  }

  return <>
    <Panel title="Financial accounts" kicker="01 · Setup" description="Use one working account per statement and Wave ledger. This pilot does not connect to a live bank or write to Wave.">
      {view.accounts.length > 0 && <div className={styles.accountList}>
        {view.accounts.map(item => <div key={item.id} className={styles.listRow}>
          <strong>{item.name}</strong><span>{word(item.kind)}{item.institution ? " · " + financialInstitutions[item.institution].name : ""}</span>{item.id === account?.id && <Badge>Working account</Badge>}
        </div>)}
      </div>}
      {canManage ? <form onSubmit={addAccount} className={styles.inlineForm}>
        <label>Account name<input required value={accountName} onChange={event => setAccountName(event.target.value)} placeholder="e.g. Operating checking" /></label>
        <label>Account type<select value={accountKind} onChange={event => setAccountKind(event.target.value as AccountingAccount["kind"])}>
          <option value="BANK">Bank</option><option value="CARD">Card</option><option value="CASH">Cash</option>
        </select></label>
        <Button submit primary disabled={disabled || !accountName.trim()}>Add account</Button>
      </form> : <p className={styles.hint}>A manager sets up financial accounts and manages the test feed.</p>}
      {account && canManage && <form className={styles.inlineForm} onSubmit={event => {
        event.preventDefault();
        void run({ action: "SET_ACCOUNT_OPEN_DATE", accountId: account.id, openedOn }, "Account opening date saved.");
      }}>
        <label>{account.name} opening date (if known)<input type="date" value={openedOn} onChange={event => setOpenedOn(event.target.value)} /></label>
        <Button submit disabled={disabled || openedOn === (account.openedOn ?? "")}>Save opening date</Button>
      </form>}
      {account && (!account.openedOn || account.openedOn <= historicalStart + "-31") && <details className={styles.inset} open={showOpening || undefined}>
        <summary>December 2025 opening evidence</summary>
        <p>Review the prior statement and Wave closing report, or equivalent opening evidence if no November sign-off is in the app. This does not post an opening journal.</p>
        {starting && <p>Reviewed {starting.on} · Statement {money(starting.bankCents)} · Wave {money(starting.waveCents)} · {starting.reference}</p>}
        {canReview && <form className={styles.formStack} onSubmit={event => {
          event.preventDefault();
          void run({ action: "SET_BACKFILL_OPENING", accountId: account.id, on: baselineDate, bank: baselineBank, wave: baselineWave, reference: baselineRef }, "December opening evidence saved.");
        }}>
          <div className={styles.formGrid}>
            <label>Opening evidence date<input type="date" required min="2025-12-01" max="2025-12-31" value={baselineDate} onChange={event => setBaselineDate(event.target.value)} /></label>
            <label>Statement opening (USD)<input required inputMode="decimal" value={baselineBank} onChange={event => setBaselineBank(event.target.value)} /></label>
            <label>Wave opening (USD)<input required inputMode="decimal" value={baselineWave} onChange={event => setBaselineWave(event.target.value)} /></label>
            <label>Opening evidence reference<input required minLength={8} maxLength={180} value={baselineRef} onChange={event => setBaselineRef(event.target.value)} /></label>
          </div>
          <Button submit disabled={disabled}>Save reviewed opening evidence</Button>
        </form>}
      </details>}
      {account && account.kind !== "CASH" && <div className={styles.inset}>
        <div className={styles.rowHead}><div><h3>{institutionDetails?.name ?? "Bank or card statement source"}</h3>
          <p>{institutionDetails?.fileHint ?? "Choose your statement institution to see its file import guidance."}</p></div><Badge>Live feed not connected</Badge></div>
        {institutionDetails?.help && <a href={institutionDetails.help} target="_blank" rel="noreferrer">{institutionDetails.helpLabel}</a>}
        {canManage && <form className={styles.inlineForm} onSubmit={event => {
          event.preventDefault();
          void run({ action: "SET_ACCOUNT_INSTITUTION", accountId: account.id, institution }, "Statement institution saved.");
        }}>
          <label>Financial institution<select aria-label="Financial institution" value={institution} onChange={event => setInstitution(event.target.value as FinancialInstitution | "")}>
            <option value="">Not selected</option>
            {Object.entries(financialInstitutions).map(([key, details]) => <option key={key} value={key}>{details.name}</option>)}
          </select></label>
          <Button submit disabled={disabled || institution === (account.institution ?? "")}>Save institution</Button>
        </form>}
      </div>}
      {account && <div className={styles.inset}>
        <div className={styles.rowHead}><div><h3>Test feed · {account.name}</h3><p>Sandbox setting only. No credentials, automatic sync, or live connection.</p></div><Badge tone={account.testFeed === "READY" ? "good" : "neutral"}>{word(account.testFeed)}</Badge></div>
        {canManage && <form className={styles.inlineForm} onSubmit={event => {
          event.preventDefault();
          void run({ action: "SET_FEED", accountId: account.id, status: feedValue }, "Test feed setting saved.").then(result => { if (result) setFeed(""); });
        }}>
          <label>Test feed setting<select value={feedValue} onChange={event => setFeed(event.target.value as AccountingAccount["testFeed"])}>
            <option value="DISCONNECTED">Disconnected</option><option value="READY">Ready</option><option value="PAUSED">Paused</option>
          </select></label>
          <Button submit disabled={disabled || feedValue === account.testFeed}>Save setting</Button>
        </form>}
      </div>}
    </Panel>
    <Panel title="Import accounting evidence" kicker="02 · Capture" description={account ? `Working account: ${account.name}. Upload or paste a CSV and check the preview before importing.` : "Upload or paste a CSV and check the preview before importing."}>
      {!account ? <Empty>{canManage ? "Add an account above to start an import." : "Ask a manager to add a financial account before importing."}</Empty> : <>
        <form className={styles.formStack} onSubmit={previewImport}>
          <div className={styles.formGrid}>
            <label>Evidence type<select value={kind} onChange={event => { const next = event.target.value as AccountingBatch["kind"]; setKind(next); setMapping(account.importProfiles?.[next]?.mapping ?? {}); setNoHeader(account.importProfiles?.[next]?.noHeader ?? false); setSourceAccount(account.importProfiles?.[next]?.sourceAccount ?? ""); }}>
              {Object.entries(batchKinds).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
            </select></label>
            <label>Import label<input required value={label} onChange={event => setLabel(event.target.value)} placeholder="e.g. June operating statement" /></label>
            <label>Period start<input required type="date" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)} /></label>
            <label>Period end<input required type="date" value={to} min={from || undefined} onChange={event => setTo(event.target.value)} /></label>
            {balancesRequired && <>
              <label>Opening balance (USD)<input required value={opening} onChange={event => setOpening(event.target.value)} placeholder="0.00" /></label>
              <label>Ending balance (USD)<input required value={ending} onChange={event => setEnding(event.target.value)} placeholder="0.00" /></label>
            </>}
          </div>
          {balancesRequired && <p className={styles.hint}>Use signed dollar amounts. Enter a minus sign for a negative balance.</p>}
          {feedBlocked && <p className={styles.hint}>A manager must set the test feed to Ready before importing sandbox events.</p>}
          <div className={styles.inset}>
            <label>Choose CSV file<input type="file" accept=".csv,text/csv" onChange={async event => {
              const input = event.currentTarget;
              const file = input.files?.[0];
              input.value = "";
              if (!file) return;
              const version = ++fileVersion.current;
              setFileError("");
              try {
                const content = await file.text();
                if (version !== fileVersion.current) return;
                setCsv(content);
                setLabel(current => current || file.name.replace(/\.csv$/i, ""));
              } catch {
                if (version === fileVersion.current) setFileError("That file could not be read. Try again or paste the CSV below.");
              }
            }} /></label>
            {fileError && <p role="alert" className={styles.errorText}>{fileError}</p>}
            <label>CSV contents<textarea required rows={5} value={csv} onChange={event => { fileVersion.current++; setCsv(event.target.value); setFileError(""); }} aria-describedby={inputId} placeholder={kind === "TEST_FEED" ? "Date,Description,Amount,Provider ID,Status\n2026-06-01,Example deposit,125.00,sandbox-1,POSTED" : kind === "PROCESSOR" ? "Date,Description,Payout ID,Gross,Fee,Net\n2026-06-01,Example payout,payout-1,130.00,5.00,125.00" : "Date,Description,Amount\n2026-06-01,Example deposit,125.00"} /></label>
            <p className={styles.hint} id={inputId}>Include the header row. {kind === "WAVE" ? "Export a single account or enter its exact source account below. Wave debit and credit columns use the asset convention." : kind === "PROCESSOR" ? "Include the payout ID and signed net amount, or gross and fee amounts." : kind === "TEST_FEED" ? "Use sandbox fixtures with a stable provider ID for each event." : "Use signed amounts or separate credit and debit columns."}</p>
          </div>
          <details className={styles.disclosure}>
            <summary>Column mapping and source account</summary>
            <p className={styles.hint}>Enter the exact CSV header for each field you want to override. Leave the others blank.</p>
            <div className={styles.formGrid}>
              {availableFields.map(([field, name]) => <label key={field}>{name} column
                <input value={mapping[field] ?? ""} onChange={event => setMapping(current => ({ ...current, [field]: event.target.value }))} />
              </label>)}
              <label>Source account filter<input value={sourceAccount} onChange={event => setSourceAccount(event.target.value)} placeholder="Optional exact account name in file" /></label>
            </div>
          </details>
          <label className={styles.check}><input type="checkbox" checked={noHeader} onChange={event => { setNoHeader(event.target.checked); setMapping({}); }} />
            First row is a transaction, not column names
          </label>
          {noHeader && <p className={styles.hint}>Open the column mapping and enter positions such as Column 1, Column 2, and Column 5. Map every required field. The first row will be included.</p>}
          <div className={styles.actions}>
            {canManage && <Button onClick={() => void run({ action: "SET_IMPORT_PROFILE", accountId: account.id, kind, mapping: body.mapping, sourceAccount: body.sourceAccount, noHeader }, "Import mapping saved for this account and source.")} disabled={disabled}>Save mapping for next time</Button>}
            <Button submit primary={!currentPreview} disabled={disabled || feedBlocked || !csv.trim() || !label.trim()}>Preview import</Button>
            {preview && !currentPreview && <span className={styles.hint}>Inputs or records changed. Preview again before importing.</span>}
          </div>
        </form>
        {currentPreview && <section className={styles.inset} aria-label="Import preview">
          <div className={styles.rowHead}><div><h3>Import preview</h3><p role="status">{currentPreview.totalRows ?? currentPreview.rows.length} rows · {currentPreview.duplicates} duplicates · {currentPreview.errors.length} issues{currentPreview.ignored ? ` · ${currentPreview.ignored} ignored` : ""}</p></div>
            <Button primary onClick={() => void importFile()} disabled={disabled || feedBlocked || currentPreview.errors.length > 0}>Import evidence</Button>
          </div>
          {currentPreview.errors.length > 0 && <ul className={styles.issueList}>{currentPreview.errors.map((error, index) => <li key={index}>{error}</li>)}</ul>}
          {currentPreview.rows.length > 0 && <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Preview rows">
            <table><thead><tr><th scope="col">Date</th><th scope="col">Description</th><th scope="col">Amount</th><th scope="col">Source ID</th></tr></thead><tbody>
              {currentPreview.rows.map((row, index) => <tr key={index}><td>{row.date}</td><td>{row.description}</td><td className={styles.amount}>{money(row.cents)}</td><td>{row.sourceKey || "—"}</td></tr>)}
            </tbody></table>
          </div>}
          {(currentPreview.totalRows ?? currentPreview.rows.length) > currentPreview.rows.length && <p className={styles.hint}>Showing the first {currentPreview.rows.length} preview rows.</p>}
        </section>}
      </>}
    </Panel>
    {account && <Panel title="Import history" description={account.name}>
      {batches.length ? <div className={styles.records}>
        {batches.map(batch => <article className={styles.rowHead} key={batch.id}>
          <div><h3>{batch.label}</h3><p>{batchKinds[batch.kind]} · {range(batch)} · {timestamp(batch.at)}</p></div><Badge>{batch.count} rows</Badge>
        </article>)}
      </div> : <Empty>No imports for this account yet.</Empty>}
    </Panel>}
  </>;
}


type Balance = ReturnType<typeof reconciliation>;
const sum = (rows: AccountingRow[]) => rows.reduce((total, row) => total + row.cents, 0);

function BalanceSummary({ balance }: { balance: Balance }) {
  return <dl className={styles.metrics}>
    <div><dt>Bank ending</dt><dd>{money(balance.bankEnding)}</dd><small>Movement {money(balance.bankMovement)}</small></div>
    <div><dt>Wave ending</dt><dd>{money(balance.bookEnding)}</dd><small>Movement {money(balance.bookMovement)}</small></div>
    <div><dt>Timing adjustment</dt><dd>{money(balance.timing)}</dd><small>{balance.unmatchedBook.length} unmatched Wave rows</small></div>
    <div data-difference={balance.difference !== 0}><dt>Difference</dt><dd>{money(balance.difference)}</dd><small>{balance.unmatchedBank.length} unmatched bank rows</small></div>
  </dl>;
}

function Issues({ balance }: { balance: Balance }) {
  return balance.issues.length
    ? <ul className={styles.issueList}>{balance.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
    : <p className={styles.ready}><Badge tone="good">Checks clear</Badge> No reconciliation blockers for the selected pair.</p>;
}

function rowLabel(row: AccountingRow) {
  return `${row.date} · ${row.description} · ${money(row.cents)}`;
}

function RowChoice({ row, selected, onChange, disabled }: {
  row: AccountingRow; selected: boolean; onChange: () => void; disabled: boolean;
}) {
  return <label className={styles.rowChoice}>
    <input type="checkbox" checked={selected} onChange={onChange} disabled={disabled} />
    <span><strong>{row.description}</strong><small>{row.date}{row.group ? ` · Payout ${row.group}` : ""}{row.grossCents !== undefined ? ` · Gross ${money(row.grossCents)}` : ""}{row.feeCents !== undefined ? ` · Fee ${money(row.feeCents)}` : ""}{row.status !== "POSTED" ? ` · ${word(row.status)}` : ""}</small></span>
    <b className={styles.amount}>{money(row.cents)}</b>
  </label>;
}

function TimingEditor({ row, disabled, run }: { row: AccountingRow; disabled: boolean; run: Run }) {
  const [reason, setReason] = useState(row.timing?.reason ?? "");
  return <details className={styles.timing}>
    <summary>{row.timing ? "Edit timing item" : "Mark as timing item"}</summary>
    <form className={styles.inlineForm} onSubmit={event => {
      event.preventDefault();
      void run({ action: "TIMING", rowId: row.id, reason: reason.trim() }, "Timing reason saved.");
    }}>
      <label>Timing reason<input value={reason} onChange={event => setReason(event.target.value)} placeholder="e.g. Deposit expected to clear July 3" maxLength={500} /></label>
      <Button submit disabled={disabled || !reason.trim() || reason.trim().length < 12 || reason.trim() === row.timing?.reason}>Save reason</Button>
      {row.timing && <Button disabled={disabled} onClick={() => void run({ action: "TIMING", rowId: row.id, reason: "" }, "Timing reason cleared.").then(result => { if (result) setReason(""); })}>Clear timing</Button>}
    </form>
  </details>;
}

function Reconcile({ view, account, rows, bank, wave, balance, pickers, disabled, run, openImport }: {
  view: AccountingView; account: AccountingAccount; rows: AccountingRow[]; bank?: AccountingBatch; wave?: AccountingBatch; balance: Balance | null;
  pickers: ReactNode; disabled: boolean; run: Run; openImport: ReactNode;
}) {
  const [selection, setSelection] = useState({ bankIds: [] as string[], bookIds: [] as string[], processorIds: [] as string[] });
  const closed = view.closes.some(close => close.accountId === account.id && close.status === "CLOSED" &&
    [bank, wave].some(batch => batch && batch.from <= close.to && batch.to >= close.from));
  const matchedIds = new Set(view.matches.flatMap(match => [...match.bankIds, ...match.bookIds, ...match.processorIds]));
  const bankRows = bank ? rows.filter(row => row.kind === "BANK" && row.status === "POSTED" && row.batchIds.includes(bank.id) && !matchedIds.has(row.id)) : [];
  const bookRows = wave ? rows.filter(row => row.kind === "WAVE" && row.status === "POSTED" && row.batchIds.includes(wave.id) && !matchedIds.has(row.id)) : [];
  const processorGroups = new Set(bank ? rows.filter(row => row.kind === "PROCESSOR" && row.status === "POSTED" && row.group && Math.min(Date.parse(row.date) - Date.parse(bank.from), Date.parse(bank.to) - Date.parse(row.date)) >= -5 * 86_400_000).map(row => row.group) : []);
  const processorRows = rows.filter(row => row.kind === "PROCESSOR" && row.status === "POSTED" && row.group && processorGroups.has(row.group) && !matchedIds.has(row.id) &&
    !view.closes.some(close => close.accountId === account.id && close.status === "CLOSED" && row.date >= close.from && row.date <= close.to));
  const relevantIds = new Set(rows.filter(row => (bank && row.batchIds.includes(bank.id)) || (wave && row.batchIds.includes(wave.id))).map(row => row.id));
  const matches = view.matches.filter(match => match.accountId === account.id && (!bank || !wave || [...match.bankIds, ...match.bookIds].some(id => relevantIds.has(id))));
  const eligibleBank = new Set(bankRows.map(row => row.id));
  const eligibleBook = new Set(bookRows.filter(row => !row.timing).map(row => row.id));
  const eligibleProcessor = new Set(processorRows.map(row => row.id));
  const selected = {
    bankIds: selection.bankIds.filter(id => eligibleBank.has(id)),
    bookIds: selection.bookIds.filter(id => eligibleBook.has(id)),
    processorIds: selection.processorIds.filter(id => eligibleProcessor.has(id)),
  };
  const accountSuggestions = useMemo(() => suggestedMatches(view, account.id), [view, account.id]);
  const suggestions = accountSuggestions.filter(suggestion =>
    suggestion.bankIds.every(id => eligibleBank.has(id)) && suggestion.bookIds.every(id => eligibleBook.has(id)) &&
    suggestion.processorIds.every(id => eligibleProcessor.has(id)));
  const bankTotal = sum(bankRows.filter(row => selected.bankIds.includes(row.id)));
  const bookTotal = sum(bookRows.filter(row => selected.bookIds.includes(row.id)));
  const processorTotal = sum(processorRows.filter(row => selected.processorIds.includes(row.id)));
  const selectedPayout = processorRows.find(row => selected.processorIds.includes(row.id))?.group;
  const payoutComplete = !selectedPayout || rows.filter(row => row.kind === "PROCESSOR" && row.status === "POSTED" && row.group === selectedPayout).every(row => selected.processorIds.includes(row.id)) && processorRows.filter(row => selected.processorIds.includes(row.id)).every(row => row.group === selectedPayout);
  const samePeriod = bank?.from === wave?.from && bank?.to === wave?.to;
  const canMatch = samePeriod && !!selected.bankIds.length && !!selected.bookIds.length && bankTotal === bookTotal &&
    (!selected.processorIds.length || (payoutComplete && processorTotal === bankTotal)) && Object.values(selected).every(ids => ids.length <= 100);

  function toggle(lane: keyof typeof selection, id: string) {
    setSelection({ ...selected, [lane]: selected[lane].includes(id) ? selected[lane].filter(value => value !== id) : [...selected[lane], id] });
  }

  return <>
    <Panel title="Reconciliation" kicker="01 · Compare" description={account.name} action={openImport}>
      {pickers}
      {!balance ? <Empty>Import a bank statement and Wave ledger to compare balances and match entries.</Empty> : <BalanceSummary balance={balance} />}
      {balance && <Issues balance={balance} />}
      {closed && <p className={styles.hint}><Badge>Closed period</Badge> A reviewer must reopen the period before changing these matches.</p>}
    </Panel>
    {balance && <>
      {!!suggestions.length && <Panel title="Suggested matches" description="Check the evidence in each group before saving a match." action={<Button disabled={disabled || closed || !samePeriod} onClick={() => void run({ action: "MATCH_SUGGESTIONS", accountId: account.id, bankIds: suggestions.map(item => item.bankIds[0]) }, "Clear matches saved.")}>Confirm clear matches</Button>}>
        <div className={styles.records}>{suggestions.map(suggestion => {
          const ids = [...suggestion.bankIds, ...suggestion.bookIds, ...suggestion.processorIds];
          return <article key={ids.join(":")} className={styles.rowHead}>
            <div><h3>{suggestion.reason}</h3><p>{ids.map(id => rows.find(row => row.id === id)).filter(row => row !== undefined).map(row => `${word(row.kind)} · ${rowLabel(row)}`).join(" / ")}</p></div>
            <Button disabled={disabled || closed || !samePeriod} onClick={() => void run({ action: "MATCH_SUGGESTIONS", accountId: account.id, bankIds: suggestion.bankIds }, "Suggested match saved.")}>Confirm suggested match</Button>
          </article>;
        })}</div>
      </Panel>}
      <Panel title="Match entries" kicker="02 · Reconcile" description="Select matching posted amounts from the bank and Wave. If you include a processor payout, select every entry in that payout. Its net must match the bank and Wave totals.">
        <div className={styles.lanes}>
          <fieldset><legend>Bank <span>{bankRows.length}</span></legend>{bankRows.length ? bankRows.map(row => <div key={row.id} className={styles.laneItem}><RowChoice row={row} selected={selected.bankIds.includes(row.id)} onChange={() => toggle("bankIds", row.id)} disabled={disabled || closed} /><SourceReceipts kind="bank" id={row.id} /></div>) : <p className={styles.hint}>No unmatched posted bank entries.</p>}</fieldset>
          <fieldset><legend>Wave <span>{bookRows.length}</span></legend>{bookRows.length ? bookRows.map(row => <div key={row.id} className={styles.laneItem}>
            <RowChoice row={row} selected={selected.bookIds.includes(row.id)} onChange={() => toggle("bookIds", row.id)} disabled={disabled || closed || !!row.timing} />
            {row.timing && <p className={styles.hint}>Timing · {row.timing.reason}</p>}
            {!closed && <TimingEditor key={row.timing?.at ?? "none"} row={row} disabled={disabled} run={run} />}
          </div>) : <p className={styles.hint}>No unmatched posted Wave entries.</p>}</fieldset>
          <fieldset><legend>Processor <span>{processorRows.length}</span></legend>{processorRows.length ? processorRows.map(row => <RowChoice key={row.id} row={row} selected={selected.processorIds.includes(row.id)} onChange={() => toggle("processorIds", row.id)} disabled={disabled || closed} />) : <p className={styles.hint}>No processor evidence in this period.</p>}</fieldset>
        </div>
        {bank && wave && selected.bankIds.length === 1 && !closed && samePeriod &&
          <ReviewAssistant task="match" key={selected.bankIds[0]} rowId={selected.bankIds[0]} bankId={bank.id} waveId={wave.id}
            revision={view.revision} disabled={disabled} onStage={candidate => { if (candidate.match) setSelection(candidate.match); }} />}
        <div className={styles.actionBar}>
          <div><strong>Selected totals</strong><p>Bank {money(bankTotal)} · Wave {money(bookTotal)}{selected.processorIds.length ? ` · Processor ${money(processorTotal)}` : ""}</p>{!samePeriod && <p>Choose files with identical period dates to save a match.</p>}{!payoutComplete && <p>Select every entry in the same processor payout.</p>}</div>
          <Button primary disabled={disabled || closed || !canMatch} onClick={() => void run({ action: "MATCH", accountId: account.id, ...selected }, "Match saved.").then(result => {
            if (result) setSelection({ bankIds: [], bookIds: [], processorIds: [] });
          })}>Save match</Button>
        </div>
      </Panel>
    </>}
    <Panel title="Saved matches" description="Matched entries stay linked to their source evidence.">
      {matches.length ? <div className={styles.records}>{matches.map(match => <article key={match.id} className={styles.rowHead}>
        <div><h3>{match.bankIds.length} bank · {match.bookIds.length} Wave{match.processorIds.length ? ` · ${match.processorIds.length} processor` : ""}</h3>
          <p>{[...match.bankIds, ...match.bookIds, ...match.processorIds].map(id => rows.find(row => row.id === id)?.description || id).join(" · ")}</p>
          <p>{timestamp(match.at)} · {match.actor}</p>
          {match.bankIds.map(id => <SourceReceipts key={id} kind="bank" id={id} label={rows.find(row => row.id === id)?.description} />)}
        </div>
        <Button disabled={disabled || closed || rows.some(row => [...match.bankIds, ...match.bookIds, ...match.processorIds].includes(row.id) && view.closes.some(close => close.accountId === account.id && close.status === "CLOSED" && row.date >= close.from && row.date <= close.to))} onClick={() => void run({ action: "UNMATCH", matchId: match.id }, "Match removed. Entries are available for reconciliation again.")}>Remove match</Button>
      </article>)}</div> : <Empty>No saved matches for this account and selection.</Empty>}
    </Panel>
  </>;
}


type AllocationInput = { account: string; amount: string; pathway: string; reference: string };
const blankLine = (amount = ""): AllocationInput => ({ account: "", amount, pathway: "", reference: "" });

function inputCents(value: string): number | null {
  const trimmed = value.trim();
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, fraction = ""] = trimmed.replace(/[-,]/g, "").split(".");
  const cents = (Number(whole) * 100 + Number(fraction.padEnd(2, "0"))) * (trimmed.startsWith("-") ? -1 : 1);
  return Number.isSafeInteger(cents) && Math.abs(cents) <= 2_147_483_647 ? cents : null;
}

function AllocationEditor({ view, row, draft, disabled, run }: {
  view: AccountingView; row: AccountingRow; draft?: AccountingAllocation; disabled: boolean; run: Run;
}) {
  const [lines, setLines] = useState(() => draft?.lines.map((line, id) => ({
    id, account: line.account, amount: dollars(line.cents), pathway: line.pathway ?? "", reference: line.reference ?? "",
  })) ?? [{ id: 0, ...blankLine(dollars(row.cents)) }]);
  const nextId = useRef(lines.length);
  const suggestion = allocationSuggestion(view, row);
  const amounts = lines.map(line => inputCents(line.amount));
  const complete = amounts.every(amount => amount !== null);
  const total = amounts.reduce<number>((value, amount) => value + (amount ?? 0), 0);
  const remaining = row.cents - total;
  const valid = complete && remaining === 0 && lines.every((line, index) => line.account.trim() && amounts[index] !== null && Math.sign(amounts[index] ?? 0) === Math.sign(row.cents));
  const locked = view.closes.some(close => close.accountId === row.accountId && close.status === "CLOSED" && row.date >= close.from && row.date <= close.to);

  function update(id: number, value: Partial<AllocationInput>) {
    setLines(items => items.map(item => item.id === id ? { ...item, ...value } : item));
  }

  return <form className={styles.formStack} onSubmit={event => {
    event.preventDefault();
    if (!valid || locked) return;
    void run({ action: "SAVE_ALLOCATION", rowId: row.id, lines: lines.map(line => ({
      account: line.account.trim(), amount: line.amount.trim(), pathway: line.pathway.trim() || undefined, reference: line.reference.trim() || undefined,
    })) }, "Allocation draft saved.");
  }}>
    <div className={styles.actionBar}><div><strong>{row.description}</strong><p>{row.date} · {money(row.cents)} to allocate</p></div><Badge>{draft ? "Editing draft" : "New draft"}</Badge></div>
    {locked && <p className={styles.hint}>A reviewer must reopen the period before allocations for this row can change.</p>}
    {suggestion && <div className={styles.suggestion}>
      <div><strong>{suggestion.account}{suggestion.pathway ? ` · ${suggestion.pathway}` : ""}</strong><p>{suggestion.reason}</p></div>
      <Button disabled={disabled || locked} onClick={() => update(lines[0].id, { account: suggestion.account, pathway: suggestion.pathway ?? "" })}>Use on first line</Button>
    </div>}
    {!locked && <ReviewAssistant task="allocation" rowId={row.id} revision={view.revision} disabled={disabled}
      onStage={candidate => { if (candidate.allocation) update(lines[0].id, { account: candidate.allocation.account, pathway: candidate.allocation.pathway ?? "" }); }} />}
    <fieldset disabled={disabled || locked} className={styles.editorFields}>
      <legend className={styles.srOnly}>Allocation split lines</legend>
      {lines.map((line, index) => <fieldset key={line.id} className={styles.splitLine}>
        <legend>Line {index + 1}</legend>
        <div className={styles.formGrid}>
          <label>Ledger account<input required value={line.account} onChange={event => update(line.id, { account: event.target.value })} placeholder="e.g. Merchant fees" /></label>
          <label>Signed amount (USD)<input required value={line.amount} onChange={event => update(line.id, { amount: event.target.value })} placeholder="0.00" /></label>
          <label>Pathway <small>Optional</small><input value={line.pathway} onChange={event => update(line.id, { pathway: event.target.value })} /></label>
          <label>Reference <small>Optional</small><input value={line.reference} onChange={event => update(line.id, { reference: event.target.value })} /></label>
          {view.external.length > 0 && <label>Copy operational reference<select value="" onChange={event => {
            const evidence = view.external.find(item => item.id === event.target.value);
            if (evidence) update(line.id, { reference: evidence.reference, pathway: evidence.pathway ?? line.pathway });
          }}><option value="">Select a read-only reference</option>{view.external.map(item => <option key={item.id} value={item.id}>{item.date} · {item.label} · {item.reference}</option>)}</select></label>}
          {lines.length > 1 && <div className={styles.end}><Button onClick={() => setLines(items => items.filter(item => item.id !== line.id))}>Remove line {index + 1}</Button></div>}
        </div>
      </fieldset>)}
      <div className={styles.actions}><Button disabled={lines.length >= 20} onClick={() => {
        const id = nextId.current++;
        setLines(items => [...items, { id, ...blankLine(complete && remaining !== 0 ? dollars(remaining) : "") }]);
      }}>Add split line</Button></div>
    </fieldset>
    <div className={styles.actionBar}>
      <div><strong>{complete ? `${money(remaining)} remaining` : "Enter an amount on every line"}</strong><p>Use the same sign on every line. Splits must add up to {money(row.cents)}.</p></div>
      <Button submit primary disabled={disabled || locked || !valid}>Save draft</Button>
    </div>
  </form>;
}

function ConfirmExport({ allocation, row, rows, view, disabled, run }: {
  allocation: AccountingAllocation; row: AccountingRow; rows: AccountingRow[]; view: AccountingView; disabled: boolean; run: Run;
}) {
  const [postedRowId, setPostedRowId] = useState("");
  const exportedAt = allocation.confirmation;
  const evidence = rows.filter(item => item.kind === "WAVE" && item.status === "POSTED" && item.cents === row.cents &&
    !view.allocations.some(other => other.postedRowId === item.id) &&
    !!allocation.exportId && item.description.toUpperCase().includes(allocation.exportId.toUpperCase()) &&
    !!exportedAt && view.batches.some(batch => item.batchIds.includes(batch.id) && batch.kind === "WAVE" && batch.at > exportedAt));
  const selected = evidence.some(item => item.id === postedRowId) ? postedRowId : "";
  return <form className={styles.formStack} onSubmit={event => {
    event.preventDefault();
    if (selected) void run({ action: "CONFIRM_EXPORT", id: allocation.id, postedRowId: selected }, "Wave posting evidence linked.");
  }}>
    <p className={styles.hint}>Put the full export reference <strong>{allocation.exportId}</strong> in the Wave journal memo. After posting, import a Wave ledger with an unused row for the same account and {money(row.cents)}.</p>
    <div className={styles.inlineForm}><label>Wave posting evidence<select value={selected} required onChange={event => setPostedRowId(event.target.value)}>
      <option value="">{evidence.length ? "Select the posted Wave row" : "No eligible Wave rows imported"}</option>
      {evidence.map(item => <option key={item.id} value={item.id}>{rowLabel(item)}</option>)}
    </select></label>
    <Button submit disabled={disabled || !selected}>Confirm Wave posting</Button></div>
  </form>;
}

function DismissAllocation({ id, disabled, run }: { id: string; disabled: boolean; run: Run }) {
  const [reason, setReason] = useState("");
  return <details className={styles.disclosure}>
    <summary>Dismiss proposal</summary>
    <form className={styles.inlineForm} onSubmit={event => {
      event.preventDefault();
      if (reason.trim()) void run({ action: "DISMISS_ALLOCATION", id, reason: reason.trim() }, "Allocation dismissed. The reason was recorded.");
    }}>
      <label>Dismissal reason<input required maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></label>
      <Button submit disabled={disabled || !reason.trim()}>Confirm dismissal</Button>
    </form>
  </details>;
}

function Allocations({ view, rows, canReview, disabled, run, openImport, period }: {
  view: AccountingView; rows: AccountingRow[]; canReview: boolean; disabled: boolean; run: Run; openImport: ReactNode;
  period?: Pick<AccountingBatch, "from" | "to"> | null;
}) {
  const [source, setSource] = useState("");
  const sourceId = useId();
  const [exportIds, setExportIds] = useState<string[]>([]);
  const [rule, setRule] = useState({ contains: "", account: "", pathway: "" });
  const byRow = new Map(view.allocations.map(allocation => [allocation.rowId, allocation]));
  const periodRows = period ? rows.filter(row => row.date >= period.from && row.date <= period.to) : rows;
  const byId = new Map(periodRows.map(row => [row.id, row]));
  const matched = new Set(view.matches.flatMap(match => match.bankIds));
  const isLocked = (row: AccountingRow) => view.closes.some(close => close.accountId === row.accountId && close.status === "CLOSED" && row.date >= close.from && row.date <= close.to);
  const transfers = linkedTransferRows(view);
  const sources = periodRows.filter(row => row.kind === "BANK" && row.status === "POSTED" && row.cents !== 0 && !transfers.has(row.id) && !matched.has(row.id) && !isLocked(row) && (!byRow.has(row.id) || byRow.get(row.id)?.status === "DRAFT"));
  const selectedSource = sources.find(row => row.id === source);
  const draft = selectedSource ? byRow.get(selectedSource.id) : undefined;
  const queue = view.allocations.filter(allocation => byId.has(allocation.rowId));
  const selections = exportIds.filter(id => queue.some(allocation => allocation.id === id && allocation.status === "APPROVED" && !matched.has(allocation.rowId) && !isLocked(byId.get(allocation.rowId)!)));

  async function exportSelected(ids = selections, replay = false) {
    const result = await run({ action: "EXPORT", ids }, replay ? "Existing adjustment worksheet downloaded again." : "Adjustment worksheet downloaded. Post manually in Wave, then import the posting evidence.");
    if (result && "csv" in result) {
      download(result.csv, `wave-allocations-${result.exportId}.csv`);
      setExportIds([]);
    }
  }

  return <>
    <Panel title="Allocation desk" kicker="01 · Prepare" description="Assign bank activity to ledger accounts. Split a single transaction when it belongs in more than one account." action={openImport}>
      {sources.length ? <>
        <label>Source transaction<select id={sourceId} value={selectedSource?.id ?? ""} onChange={event => setSource(event.target.value)}>
          <option value="">Select a posted bank entry</option>
          {sources.map(row => <option key={row.id} value={row.id}>{rowLabel(row)}{byRow.has(row.id) ? " · Draft" : ""}</option>)}
        </select></label>
        {selectedSource && <AllocationEditor key={`${selectedSource.id}:${draft?.at ?? ""}`} view={view} row={selectedSource} draft={draft} disabled={disabled} run={run} />}
      </> : <Empty>No posted bank entries are available for a new or editable allocation.</Empty>}
    </Panel>
    <Panel title="Review and export" kicker="02 · Hand off" description={period ? `Allocations dated ${range(period)}. Review the issue before exporting a worksheet for Wave.` : "A reviewer approves drafts and downloads an adjustment worksheet. Post manually in Wave, then import the ledger to verify posting."}>
      {queue.length ? <div className={styles.records}>{queue.map(allocation => {
        const row = byId.get(allocation.rowId)!;
        const self = allocation.createdBy === view.viewerId;
        const locked = isLocked(row);
        const alreadyMatched = matched.has(row.id);
        const exportGroup = allocation.exportId ? view.allocations.filter(item => item.exportId === allocation.exportId) : [];
        const canRedownload = exportGroup.length > 0 && exportGroup[0].id === allocation.id && exportGroup.every(item => item.status === "EXPORTED");
        return <article className={styles.record} key={allocation.id}>
          <div className={styles.rowHead}><div><h3>{row.description}</h3><p>{row.date} · {money(row.cents)} · {allocation.createdBy}</p></div>
            <Badge tone={allocation.status === "CONFIRMED" ? "good" : allocation.status === "DRAFT" ? "warn" : "neutral"}>{word(allocation.status)}</Badge>
          </div>
          <ul className={styles.lineList}>{allocation.lines.map((line, index) => <li key={index}><strong>{line.account}</strong><span>{line.pathway || "—"}{line.reference ? ` · ${line.reference}` : ""}</span><b className={styles.amount}>{money(line.cents)}</b></li>)}</ul>
          <div className={styles.actions}>
            {allocation.status === "DRAFT" && <Button disabled={disabled || locked || alreadyMatched} onClick={() => {
              setSource(row.id);
              document.getElementById(sourceId)?.focus();
            }}>Edit draft</Button>}
            {canReview && allocation.status === "DRAFT" && <Button primary disabled={disabled || locked || self || alreadyMatched} onClick={() => void run({ action: "APPROVE_ALLOCATION", id: allocation.id }, "Allocation approved.")}>Approve draft</Button>}
            {canReview && allocation.status === "APPROVED" && <label className={styles.check}><input type="checkbox" disabled={disabled || locked || alreadyMatched || (selections.length >= 100 && !selections.includes(allocation.id))} checked={selections.includes(allocation.id)} onChange={() => setExportIds(selections.includes(allocation.id) ? selections.filter(id => id !== allocation.id) : [...selections, allocation.id])} /> Select for export <span className={styles.srOnly}>{row.description}</span></label>}
            {canReview && canRedownload && <Button disabled={disabled} onClick={() => void exportSelected(exportGroup.map(item => item.id), true)}>Download worksheet again</Button>}
          </div>
          {alreadyMatched && (allocation.status === "DRAFT" || allocation.status === "APPROVED") && <p className={styles.hint}>Already matched in Wave. Dismiss this proposal instead of exporting an adjustment.</p>}
          {!locked && ((allocation.status === "DRAFT" && (self || canReview)) || (allocation.status === "APPROVED" && canReview)) && <DismissAllocation id={allocation.id} disabled={disabled} run={run} />}
          {allocation.status === "DRAFT" && canReview && self && <p className={styles.hint}>Another reviewer must approve this draft.</p>}
          {locked && allocation.status !== "CONFIRMED" && <p className={styles.hint}>This entry is in a closed period.</p>}
          {allocation.exportId && <p className={styles.hint}>Export {allocation.exportId}</p>}
          {allocation.confirmation && <p className={styles.hint}>{allocation.status === "CONFIRMED" ? "Confirmed" : "Exported"} {timestamp(allocation.confirmation)}</p>}
          {canReview && !locked && allocation.status === "EXPORTED" && <ConfirmExport allocation={allocation} row={row} rows={rows} view={view} disabled={disabled} run={run} />}
        </article>;
      })}</div> : <Empty>No allocations have been saved for this account.</Empty>}
      {canReview && !!queue.length && <div className={styles.actionBar}>
        <div><strong>{selections.length} selected</strong><p>Download a CSV for the approved entries. This does not post to Wave.</p></div>
        <Button primary onClick={() => void exportSelected()} disabled={disabled || !selections.length}>Export selected</Button>
      </div>}
    </Panel>
    <Panel title="Recurring suggestions" description="Rules suggest an account for a matching description. They never create or approve an allocation.">
      {view.rules.length ? <div className={styles.records}>{view.rules.map(item => <article key={item.id} className={styles.rowHead}>
        <div><h3>{item.contains}</h3><p>{item.account}{item.pathway ? ` · ${item.pathway}` : ""}</p></div><Badge>{item.active ? "Active" : "Inactive"}</Badge>
      </article>)}</div> : <Empty>No recurring rules yet.</Empty>}
      {canReview && <form className={styles.inlineForm} onSubmit={event => {
        event.preventDefault();
        void run({ action: "ADD_RULE", contains: rule.contains.trim(), account: rule.account.trim(), pathway: rule.pathway.trim() || undefined }, "Recurring suggestion added.").then(result => {
          if (result) setRule({ contains: "", account: "", pathway: "" });
        });
      }}>
        <label>Description contains<input required minLength={3} maxLength={80} value={rule.contains} onChange={event => setRule({ ...rule, contains: event.target.value })} /></label>
        <label>Ledger account<input required value={rule.account} onChange={event => setRule({ ...rule, account: event.target.value })} /></label>
        <label>Pathway <small>Optional</small><input value={rule.pathway} onChange={event => setRule({ ...rule, pathway: event.target.value })} /></label>
        <Button submit disabled={disabled || !rule.account.trim() || rule.contains.trim().length < 3}>Add rule</Button>
      </form>}
    </Panel>
  </>;
}


function Close({ view, account, bank, wave, balance, pickers, canReview, disabled, run, openImport, openReconcile, openAllocations, focusCloseId }: {
  focusCloseId?: string;
  view: AccountingView; account: AccountingAccount; bank?: AccountingBatch; wave?: AccountingBatch; balance: Balance | null;
  pickers: ReactNode; canReview: boolean; disabled: boolean; run: Run; openImport: ReactNode; openReconcile: ReactNode; openAllocations: ReactNode;
}) {
  const [reopen, setReopen] = useState(focusCloseId ?? "");
  const [reason, setReason] = useState("");
  const closes = view.closes.filter(close => close.accountId === account.id).slice().sort((a, b) => b.at.localeCompare(a.at));
  const focusedClose = closes.find(close => close.id === focusCloseId && close.status === "CLOSED");
  if (focusedClose) closes.sort((a, b) => Number(b.id === focusedClose.id) - Number(a.id === focusedClose.id));
  const existing = bank && wave && closes.find(close => close.status === "CLOSED" && close.bankBatchId === bank.id && close.waveBatchId === wave.id);
  const overlap = bank && closes.find(close => close.status === "CLOSED" && bank.from <= close.to && bank.to >= close.from);
  const periodRows = new Set(view.rows.filter(row => bank && row.accountId === account.id && row.date >= bank.from && row.date <= bank.to).map(row => row.id));
  const unresolved = view.allocations.filter(item => item.status !== "CONFIRMED" && periodRows.has(item.rowId)).length;

  return <>
    <Panel title="Period close" kicker="01 · Verify" description="Close a reconciled account period using a complete bank statement and Wave ledger." action={openReconcile}>
      {focusedClose && <p role="status">The selected month overlaps the signed-off period {range(focusedClose)}. Review that record in Close history below.</p>}
      {pickers}
      {bank && wave && balance ? <>
        <BalanceSummary balance={balance} />
        <Issues balance={balance} />
        {!!unresolved && <div className={styles.actionBar}><p>{unresolved} outstanding {unresolved === 1 ? "allocation blocks" : "allocations block"} close.</p>{openAllocations}</div>}
        <div className={styles.actionBar}>
          <div><strong>{range(bank)}</strong><p>{existing ? "This period is closed." : overlap ? `Overlaps the closed period ${range(overlap)}.` : "Closing locks this period against changes until a reviewer reopens it. Wave stays unchanged."}</p></div>
          {existing ? <Badge tone="good">Closed</Badge> : canReview && <Button primary disabled={disabled || !!overlap || balance.issues.length > 0 || unresolved > 0} onClick={() => void run({ action: "CLOSE", accountId: account.id, bankBatchId: bank.id, waveBatchId: wave.id }, "Period closed.")}>Close period</Button>}
        </div>
      </> : <Empty action={openImport}>Import both sources for the same account and dates before closing.</Empty>}
      {!canReview && <p className={styles.hint}>An accounting reviewer can close or reopen periods.</p>}
    </Panel>
    <Panel title="Close history" kicker="02 · Audit" description={account.name}>
      {closes.length ? <div className={styles.records}>{closes.map(close => <article key={close.id} className={styles.record}>
        <div className={styles.rowHead}>
          <div><h3>{range(close)}</h3><p>{timestamp(close.at)} · {close.actor}</p>{close.note && <p>{close.note}</p>}</div>
          <Badge tone={close.status === "CLOSED" ? "good" : "warn"}>{word(close.status)}</Badge>
        </div>
        {canReview && close.status === "CLOSED" && (reopen === close.id ? <form className={styles.inlineForm} onSubmit={event => {
          event.preventDefault();
          if (reason.trim().length < 12) return;
          void run({ action: "REOPEN", id: close.id, reason: reason.trim() }, "Period reopened. The reason was recorded.").then(result => {
            if (result) { setReopen(""); setReason(""); }
          });
        }}>
          <label>Reason for reopening<input required placeholder="Explain why the period needs to change" minLength={12} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></label>
          <Button submit primary disabled={disabled || reason.trim().length < 12}>Confirm reopen</Button>
          <Button disabled={disabled} onClick={() => { setReopen(""); setReason(""); }}>Cancel</Button>
        </form> : <div className={styles.actions}><Button disabled={disabled} onClick={() => { setReopen(close.id); setReason(""); }}>Reopen period</Button></div>)}
      </article>)}</div> : <Empty>No close records for this account yet.</Empty>}
    </Panel>
  </>;
}

function VendorBalancesPanel({ view }: { view: AccountingView }) {
  const balances = view.vendorBalances;
  return <Panel title="Vendor balances" kicker="Vendor subledger" description="Open posted and disputed vendor balances. Receivables and payables stay separate and do not change Wave.">
    {!balances ? <Empty>{view.vendorBalancesUnavailable ? "Vendor balances are unavailable. Refresh before relying on this view." : "No vendor balance data was returned."}</Empty> : <>
      <p>As of {balances.today} · Vendor records only, not company-wide receivables or payables.</p>
      {balances.totals ? <dl className={styles.metrics}>
        <div><dt>They owe us</dt><dd>{money(balances.totals.receivable)}</dd></div>
        <div><dt>We owe them</dt><dd>{money(balances.totals.payable)}</dd></div>
        <div><dt>Scheduled to collect through today</dt><dd>{money(balances.totals.receivableDue)}</dd></div>
        <div><dt>Scheduled to pay through today</dt><dd>{money(balances.totals.payableDue)}</dd></div>
      </dl> : <p role="status">Not all vendor documents fit this view. Totals are unavailable. Use Vendor Billing for a specific vendor.</p>}
      {balances.open.length ? <div className={styles.records}>{balances.open.slice(0, 100).map(item => <article className={styles.rowHead} key={item.id}>
        <div><h3><a href={item.href}>{item.vendorName}</a></h3>
          <p>{item.number} · {item.direction === "PAYABLE" ? "We owe them" : "They owe us"} · {item.dueDate ? "Next due " + item.dueDate : "No scheduled due date"}{item.disputed ? " · Disputed" : ""}</p>
        </div>
        <b className={styles.amount}>{money(item.balanceCents)}</b>
      </article>)}</div> : <Empty>No open posted vendor balances in the available records.</Empty>}
      {balances.open.length > 100 && <p>Showing the first 100 open documents, sorted by due date.</p>}
    </>}
  </Panel>;
}

function MonthEnd({ view, month: selectedMonth, setMonth, onOpen, onOpening, onSetup, onReport, onPurchases, onSales, canReview, disabled, run }: {
  view: AccountingView; month: string; setMonth: (value: string) => void;
  onOpen: (item: MonthItem, destination?: "close" | "reconcile" | "allocations" | "integrations") => void;
  onOpening: (accountId: string, period: string) => void; onSetup: (period: string) => void;
  onReport: (period: string, report: "trial" | "position" | "profit" | "locks") => void;
  onSales: (period: string) => void;
  onPurchases: (period: string, destination: "bills" | "inventory-purchases") => void;
  canReview: boolean; disabled: boolean; run: Run;
}) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago", year: "numeric", month: "2-digit" }).format(new Date());
  const history = useMemo(() => historicalReview(view, historicalStart, today), [view, today]);
  const next = history.find(item => item.applicable > 0 && !item.complete);
  const month = (closeMonthRange(selectedMonth) ? selectedMonth : "") || next?.month || (view.accounts.length ? history.at(-1)?.month : undefined) || historicalStart;
  const historyMonth = history.find(item => item.month === month);
  const through = history.filter(item => (!next || item.month < next.month) && item.complete).at(-1)?.month;
  const displayMonth = (value: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric", month: "long" })
    .format(new Date(value + "-01T12:00:00Z"));
  const queue = monthlyCloseQueue(view, month);
  const signed = queue.filter(item => item.stage === "signed").length;
  const balances = signedMonthBalances(queue);
  const checklist = guidedCloseStatus(view, month, today, queue);
  const primaryBank = queue.find(item => item.stage !== "signed") ?? queue[0];
  const missingOpening = queue.find(item => historyMonth?.baselineMissing.includes(item.account.name));
  function openBank() {
    if (missingOpening && queue.every(item => item.stage === "signed")) onOpening(missingOpening.account.id, month);
    else if (primaryBank) onOpen(primaryBank);
    else onSetup(month);
  }
  return <>
  <Panel title="Close checklist" description="Review one month at a time. Evidence stays with the month, and a reviewer signs off when it is complete. This does not close Wave.">
    <div className={styles.rowHead}>
      <label className={styles.filter}>Month to close<input type="month" value={month} onChange={event => setMonth(event.target.value)} /></label>
      <strong>{displayMonth(month)}</strong>
    </div>
    <details className={styles.assistantReview}>
      <summary>Close Assistant · What needs attention?</summary>
      <p>Next actions from the saved checklist and account records. Nothing is signed off here.</p>
      {!checklist.valid ? <p>Choose a finished month from December 2025 onward.</p> : <>
        {!queue.length && <Button onClick={() => onSetup(month)}>Set up an account</Button>}
        {missingOpening && <p><Button onClick={() => onOpening(missingOpening.account.id, month)}>Open opening evidence · {missingOpening.account.name}</Button></p>}
        {historyMonth && (historyMonth.priorMissing.length > 0 || historyMonth.continuity.length > 0) &&
          <p>Review prior-month sign-off and opening balances in the close queue below.</p>}
        <ol>
          {queue.filter(item => item.stage !== "signed").map(item => <li key={item.account.id}>
            <strong>{item.account.name}</strong>{item.issues.length ? " — " + item.issues[0] : " — Ready for account review."}{" "}
            <Button onClick={() => onOpen(item)}>{closeAccountNext(item)}</Button>
          </li>)}
          {checklist.missingTasks.map(task => <li key={task}><a href={"#close-review-" + task}>{closeReviewTasks[task].label}</a> — Review or record supporting evidence.</li>)}
        </ol>
        {checklist.stale ? <p>Signed evidence changed. An authorized reviewer needs to review the existing sign-off.</p> :
          checklist.active ? <p>This month is signed off.</p> :
            checklist.ready ? <p>Evidence is ready for the authorized reviewer’s sign-off below.</p> : null}
      </>}
    </details>
    <GuidedCloseChecklist key={month} month={month} status={checklist} signedCount={signed} accountCount={queue.length}
      canReview={canReview} disabled={disabled} openBank={openBank} openReport={report => onReport(month, report)}
      openSales={() => onSales(month)} openPurchases={destination => onPurchases(month, destination)}
      save={async (fields, success) => Boolean(await run(fields, success))} />
  </Panel>
  <Panel title="Month-end close queue" kicker="Across all accounts" description="See what still needs attention for one calendar month. Pilot sign-off is separate from locking the books in Wave.">
    {!!historyMonth?.baselineMissing.length && <p role="status" className={styles.notice}>An accounting reviewer needs to save December opening evidence in Integrations for {historyMonth.baselineMissing.join(", ")}.</p>}
    {!!historyMonth?.priorMissing.length && <p role="status" className={styles.notice}>Review the prior month’s sign-off before confirming carryover for {historyMonth.priorMissing.join(", ")}.</p>}
    {!!historyMonth?.continuity.length && <p role="status" className={styles.notice}>Opening balances don’t match the prior close or reviewed opening evidence for {historyMonth.continuity.map(item => item.name).join(", ")}. Review the prior ending balances and this month’s opening balances before treating this month as verified.</p>}
    <div className={styles.rowHead}>
      <p role="status">{signed} of {queue.length} applicable accounts signed off</p>
    </div>
    <dl className={styles.metrics}>
      <div><dt>Signed-off bank and cash statement balances</dt><dd>{balances.cashCents === null ? "Not available" : money(balances.cashCents)}</dd><small>Month-end balances, not current available cash</small></div>
      <div><dt>Signed-off card statement balances</dt><dd>{balances.cardCents === null ? "Not available" : money(balances.cardCents)}</dd><small>Cards shown separately, not netted with cash</small></div>
    </dl>
    {queue.length ? <div className={styles.records}>
      {queue.map(item => <article key={item.account.id} className={styles.record}>
        <div className={styles.rowHead}>
          <div><h3>{item.account.name}</h3>
            <p>{item.difference === null ? `${range(item)} · Balance difference not yet available` : "Unexplained balance difference: " + money(item.difference)}</p>
            {!!(item.unmatchedBank || item.unmatchedBook) && <p>{item.unmatchedBank} unmatched statement · {item.unmatchedBook} unmatched Wave</p>}
          </div>
          <Badge tone={item.stage === "signed" ? "good" : item.stage === "blocked" ? "warn" : "neutral"}>
            {item.stage === "signed" ? "Signed off" : item.stage === "blocked" ? "Needs attention" : "Ready for review"}
          </Badge>
        </div>
        {!!item.issues.length && <ul className={styles.issueList}>{item.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
        {historyMonth?.baselineMissing.includes(item.account.name) && <Button onClick={() => onOpening(item.account.id, month)}>Open opening evidence</Button>}
        <Button onClick={() => onOpen(item)}>{closeAccountNext(item)}</Button>
        {item.stage === "signed" && <Button onClick={() => onOpen(item, "reconcile")}>View reconciliation evidence</Button>}
      </article>)}
    </div> : <Empty>No applicable accounts for this month. Choose another month or add an account in Integrations.</Empty>}
  </Panel>
  <Panel title="Historical backfill" kicker="December 1, 2025 start" description="Work forward from the earliest incomplete month. Import evidence to compare with Wave, without posting the same transactions again.">
    <div className={styles.actionBar}>
      <div><strong>{through ? "Continuous sign-off through " + displayMonth(through) : "No continuous historical coverage verified yet"}</strong>
        <p>{next ? "Next month to work: " + displayMonth(next.month) : view.accounts.length ? "No open month was found among applicable periods." : "Set up each business account in Integrations to begin."}</p>
      </div>
      {next && <Button primary onClick={() => setMonth(next.month)}>Open next incomplete month</Button>}
      <Button onClick={() => setMonth(historicalStart)}>Open December 2025</Button>
    </div>
    <details>
      <summary>Review monthly coverage</summary>
      <ul className={styles.lineList}>{history.map(item => <li key={item.month}>
        <strong>{displayMonth(item.month)}</strong>
        <span>{!item.applicable ? "No applicable accounts" : item.continuity.length ? "Opening balance difference" : item.priorMissing.length ? "Prior sign-off missing" : item.baselineMissing.length ? "Opening evidence missing" : item.complete ? "Signed off" : item.signed + " of " + item.applicable + " signed off"}</span>
        <Button onClick={() => setMonth(item.month)}>Open {displayMonth(item.month)}</Button>
      </li>)}</ul>
    </details>
  </Panel>
  </>;
}

export function AccountingOverview({ view, navigate }: { view: AccountingView; navigate: (tab: Tab) => void }) {
  const [evidenceKind, setEvidenceKind] = useState("");
  const evidence = view.external.filter(item => !evidenceKind || item.kind === evidenceKind);
  const events = view.events.slice().sort((a, b) => b.at.localeCompare(a.at));
  const testRows = view.rows.filter(row => row.kind === "TEST_FEED").slice().sort((a, b) => b.date.localeCompare(a.date));

  const latestStatements = useMemo(() => latestBankStatements(view.batches), [view.batches]);
  const accounts = view.accounts.slice().sort((a, b) => a.name.localeCompare(b.name));
  const vendorTotals = view.vendorBalances?.totals;
  const overviewActions = [
    { label: "Record a transaction", icon: ArrowLeftRight, tab: "transactions" },
    { label: "Review bills", icon: ReceiptText, tab: "bills" },
    { label: "Import statement", icon: ArrowDownToLine, tab: "integrations" },
    { label: "Continue month-end", icon: CalendarCheck, tab: "month" },
  ] as const;

  return <>
    <section className={styles.overviewStart} aria-label="Quick accounting actions">
      <h2>Get to work</h2>
      <div className={styles.overviewActions}>
        {overviewActions.map(({ label, icon: Icon, tab }) => <button key={tab} type="button"
          className={styles.overviewAction} onClick={() => navigate(tab)}>
          <Icon size={19} aria-hidden="true" /> {label}
        </button>)}
      </div>
    </section>
    <div className={styles.overviewGrid}>
      <Panel title="Vendor money due" description={view.vendorBalances
        ? "Vendor invoices and bills due through " + view.vendorBalances.today + "."
        : "Vendor invoices and bills only."}>
        {vendorTotals ? <dl className={styles.overviewAmounts}>
          <div><dt>Bills we owe</dt><dd>{money(vendorTotals.payableDue)}</dd><small>{money(vendorTotals.payable)} total outstanding</small></div>
          <div><dt>Invoices owed to us</dt><dd>{money(vendorTotals.receivableDue)}</dd><small>{money(vendorTotals.receivable)} total outstanding</small></div>
        </dl> : <p className={styles.hint} role="status">{view.vendorBalancesUnavailable
          ? "Vendor balances couldn’t be loaded. Refresh data to retry."
          : "Vendor totals aren’t available for this view. Open the detail before relying on any amount."}</p>}
        <div className={styles.overviewLinks}>
          <Button onClick={() => navigate("vendors")}>View vendor balances</Button>
          <Button onClick={() => navigate("sales-balances")}>Review customer balances</Button>
        </div>
      </Panel>
      <Panel title="Bank & card statements" description="Latest imported closing balances, not live bank balances.">
        {accounts.length ? <ul className={styles.overviewAccounts}>
          {accounts.slice(0, 4).map(account => {
            const statement = latestStatements.get(account.id);
            const kind = account.kind === "CARD" ? "Credit card" : account.kind === "CASH" ? "Cash" : "Bank";
            return <li key={account.id}>
              <div><strong>{account.name}</strong><small>{kind}{account.last4 && " · ending " + account.last4}</small></div>
              <div><strong>{statement?.endingCents != null ? money(statement.endingCents) : "Balance unavailable"}</strong>
                <small>{statement ? "Statement ending " + statement.to : "No statement imported"}</small></div>
            </li>;
          })}
        </ul> : <p className={styles.hint}>No accounts set up yet.</p>}
        <div className={styles.overviewLinks}>
          <Button onClick={() => navigate("accounts")}>{accounts.length > 4 ? "View all " + accounts.length + " accounts" : "View bank & card accounts"}</Button>
        </div>
      </Panel>
      <Panel title="Financial reports" description="Dispatch Board previews reflect reviewed shadow journals. Use Wave for official financial statements and cash flow.">
        <div className={styles.overviewLinks}>
          <Button onClick={() => navigate("profit")}>Preview profit & loss</Button>
          <Button onClick={() => navigate("position")}>Preview balance sheet</Button>
          <Button onClick={() => navigate("trial")}>Open trial balance</Button>
        </div>
      </Panel>
      <Panel title="Review & close" description="Follow up on unfinished allocations and account sign-offs.">
        <dl className={styles.overviewAmounts}>
          <div><dt>Allocation drafts</dt><dd>{view.allocations.filter(item => item.status === "DRAFT").length}</dd></div>
          <div><dt>Account periods signed off</dt><dd>{view.closes.filter(item => item.status === "CLOSED").length}</dd></div>
        </dl>
        <div className={styles.overviewLinks}>
          <Button onClick={() => navigate("allocations")}>Review allocations</Button>
          <Button onClick={() => navigate("month")}>Open close checklist <ArrowRight size={15} aria-hidden="true" /></Button>
        </div>
      </Panel>
    </div>
    <details className={styles.overviewDetails}>
      <summary>Evidence, imports &amp; activity</summary>
      <Panel title="Import status" description={view.batches.length + " saved evidence batches. Nothing here posts to Wave."}>
        <div className={styles.inset}>
          <h3>Integration boundaries</h3>
          <p className={styles.hint}>Bank and processor activity are file imports. Wave posting is manual. The sandbox test feed does not contact a provider.</p>
          <div className={styles.accountList}>
            {view.accounts.map(item => <div key={item.id} className={styles.listRow}>
              <strong>{item.name}</strong><span>Test feed</span><Badge tone={item.testFeed === "READY" ? "good" : "neutral"}>{word(item.testFeed)}</Badge>
            </div>)}
          </div>
          {!!testRows.length && <details className={styles.disclosure}>
            <summary>Test feed activity · {testRows.length} rows</summary>
            <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Test feed activity">
              <table><thead><tr><th scope="col">Date</th><th scope="col">Account and description</th><th scope="col">Source ID</th><th scope="col">Amount</th><th scope="col">Status</th></tr></thead><tbody>
                {testRows.slice(0, 100).map(row => <tr key={row.id}><td>{row.date}</td><td>{view.accounts.find(account => account.id === row.accountId)?.name} · {row.description || "—"}</td><td>{row.sourceKey || "—"}</td><td className={styles.amount}>{money(row.cents)}</td><td><Badge>{word(row.status)}</Badge></td></tr>)}
              </tbody></table>
            </div>
            {testRows.length > 100 && <p className={styles.hint}>Showing the 100 most recent rows.</p>}
          </details>}
        </div>
      </Panel>
      <Panel title="Operational references" kicker="02 · Evidence" description="Recent sales and vendor records provide context only. Their amounts do not count toward bank or Wave balances.">
        {view.externalUnavailable ? <Empty>Operational references could not be loaded. Refresh to try again.</Empty> :
          view.external.length ? <>
            <label className={styles.filter}>Reference type<select value={evidenceKind} onChange={event => setEvidenceKind(event.target.value)}>
              <option value="">All types</option>
              {[...new Set(view.external.map(item => item.kind))].map(kind => <option key={kind} value={kind}>{word(kind)}</option>)}
            </select></label>
            <div className={styles.records}>{evidence.map(item => <article className={styles.rowHead} key={item.id}>
              <div><h3>{item.href?.startsWith("/") && !item.href.startsWith("//") && !item.href.includes("\\") ? <a href={item.href}>{item.label}</a> : item.label}</h3>
                <p>{item.date} · {word(item.kind)} · {item.reference}{item.pathway ? ` · ${item.pathway}` : ""}</p>
              </div>
              {item.cents !== null && <b className={styles.amount}>{money(item.cents)}</b>}
            </article>)}</div>
          </> : <Empty>No operational references were returned for this workspace.</Empty>}
      </Panel>
      <Panel title="Activity log" kicker="03 · Audit" description={`Workspace revision ${view.revision}`}>
        {events.length ? <div className={styles.records}>{events.slice(0, 100).map(event => <article className={styles.rowHead} key={event.id}>
          <div><h3 className={styles.actionTitle}>{word(event.action)}</h3><p>{event.detail}</p></div><span className={styles.hint}>{timestamp(event.at)} · {event.actor}</span>
        </article>)}</div> : <Empty>No activity recorded yet.</Empty>}
        {events.length > 100 && <p className={styles.hint}>Showing the last 100 events.</p>}
      </Panel>
    </details>
  </>;
}
