"use client";

import { type ReactNode, useMemo, useState } from "react";
import { AlertTriangle, ArrowRight, BadgeDollarSign, Boxes, BriefcaseBusiness, CarFront, CheckCircle2, ChevronRight, ClipboardList, Clock3, Gauge, Inbox, Landmark, MapPinned, MessageSquareText, Search, ShieldCheck, Sparkles, UserRoundCog, UsersRound, Wrench } from "lucide-react";
import Link from "next/link";
import { buildManagerCommandCenterBrief, type ManagerExceptionCard } from "@/lib/manager-command-center-intelligence";
import { getManagerWorkspaceHref, withManagerWorkspaceContext } from "@/lib/manager-workspace-context";
import { getTimeAwareGreeting } from "@/lib/time-aware-greeting";
import type { ManagerAction, ManagerMode, ManagerWorkHat, ManagerWorkspaceModel } from "@/server/manager-workspace/service";
import styles from "./manager-workspace.module.css";

type Density = "CALM" | "HIGH_VOLUME";
type MetricItem = { label: string; value: string | number; note: string; attention?: boolean; href?: string; icon: typeof Gauge };
type FastRoute = { description: string; href: string; icon: typeof ClipboardList; label: string; launch?: "advisor" };
const modes: Array<{ id: ManagerMode; label: string; eyebrow: string; description: string; icon: typeof Landmark }> = [
  { id: "CEO", label: "CEO", eyebrow: "Direction", description: "Business health, capital exposure, and decisions requiring executive authority.", icon: Landmark },
  { id: "COO", label: "COO", eyebrow: "Operations", description: "Keep today moving by resolving constraints, promises, and cross-team dependencies.", icon: Gauge },
  { id: "WORK", label: "My Work", eyebrow: "Execution", description: "Perform dealership work across your authorized operating hats.", icon: Wrench },
];
const hats: Array<{ id: "ALL" | ManagerWorkHat; label: string; icon: typeof CarFront }> = [
  { id: "ALL", label: "All work", icon: ClipboardList }, { id: "ADVISOR", label: "Service Advisor", icon: MessageSquareText },
  { id: "INVENTORY", label: "Inventory", icon: CarFront }, { id: "TECHNICIAN", label: "Technician", icon: Wrench },
  { id: "LOT", label: "Lot", icon: MapPinned }, { id: "PARTS", label: "Parts", icon: Boxes }, { id: "DETAIL", label: "Detail", icon: Sparkles },
];
const fastRoutes: FastRoute[] = [
  { description: "People, assignments, and the day", href: "/board", icon: ClipboardList, label: "Dispatch Board" },
  { description: "Customer, management, and internal communication", href: "/vehicles/advisor?inbox=1", icon: Inbox, label: "Unified Inbox", launch: "advisor" },
  { description: "Daily checklist, action plan, and report draft", href: "/vehicles/coo-workbook", icon: Gauge, label: "COO Workbook" },
  { description: "Lifecycle and vehicle readiness", href: "/vehicles?workspace=inventory", icon: CarFront, label: "Inventory Manager" },
  { description: "Customers, promises, and repair orders", href: "/appointments", icon: MessageSquareText, label: "Service Advisor", launch: "advisor" },
  { description: "One repair and recon advisor workspace", href: "/vehicles/recon-repair-advisor", icon: Wrench, label: "Recon / Repair Advisor" }
];
function money(cents: number) { return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(cents / 100); }
function date(value: string) { return new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); }
function words(value: string) { return value.replaceAll("_", " ").toLowerCase().replace(/\b\w/g, letter => letter.toUpperCase()); }
function hatIcon(hat: ManagerWorkHat) { const Icon = hats.find(item => item.id === hat)?.icon ?? BriefcaseBusiness; return <Icon />; }
function actionLabel(item: ManagerAction) { return item.overdue ? "Overdue" : date(item.dueAt); }

function ManagerLink({ children, href, launch, mode, openAsPage = false }: { children: ReactNode; href: string; launch?: "advisor"; mode: ManagerMode; openAsPage?: boolean }) {
  const targetHref = withManagerWorkspaceContext(href, mode, { launch });
  if (openAsPage) return <a href={targetHref}>{children}</a>;
  return <Link href={targetHref} prefetch={false}>{children}</Link>;
}

function FastRouteTabs({ mode }: { mode: ManagerMode }) {
  return <nav aria-label="Fast routes" className={styles.fastRouteTabs}>
    {fastRoutes.map((route) => <ManagerLink href={route.href} key={route.label} launch={route.launch} mode={mode} openAsPage>
      <route.icon />
      <span>{route.label}</span>
    </ManagerLink>)}
  </nav>;
}

export function ManagerWorkspace({ initialMode = "CEO", model }: { initialMode?: ManagerMode; model: ManagerWorkspaceModel }) {
  const [mode, setMode] = useState<ManagerMode>(initialMode);
  const [activeHat, setActiveHat] = useState<"ALL" | ManagerWorkHat>("ALL");
  const [density, setDensity] = useState<Density>("CALM");
  const modeDefinition = modes.find(item => item.id === mode)!;
  const modeActions = useMemo(() => {
    const matching = model.actions.filter(item => mode === "CEO" ? item.mode === "CEO" : mode === "COO" ? item.mode !== "WORK" : item.mode === "WORK" && (activeHat === "ALL" || item.hat === activeHat));
    return matching.slice(0, mode === "CEO" ? 5 : density === "CALM" ? 7 : 24);
  }, [activeHat, density, mode, model.actions]);
  const commandBrief = useMemo(() => buildManagerCommandCenterBrief(model, mode), [mode, model]);
  const topAction = commandBrief.primaryAction ?? modeActions[0] ?? null;
  const missingSources = Object.entries(model.sources).filter(([, available]) => !available).map(([source]) => words(source));
  const selectMode = (nextMode: ManagerMode) => {
    setMode(nextMode);
    setActiveHat("ALL");
    if (typeof window !== "undefined") window.history.replaceState(null, "", getManagerWorkspaceHref(nextMode));
  };

  return <section className={styles.workspace} id="manager-top">
    <Link href="/money-resources?action=review">Money & Resources · Review spending and funds</Link>
    <header className={styles.hero}>
      <div><p>Manager Workspace</p><h1>{getTimeAwareGreeting(model.user.name)}</h1><span>One calm workspace for direction, operations, and hands-on execution.</span></div>
      <nav aria-label="Manager workspace modes">{modes.map(item => { const Icon = item.icon, disabled = item.id === "CEO" && !model.user.canUseCeo || item.id === "COO" && !model.user.canUseCoo; return <button aria-pressed={mode === item.id} disabled={disabled} key={item.id} onClick={() => selectMode(item.id)} type="button"><Icon /><span><strong>{item.label}</strong><small>{item.eyebrow}</small></span></button>; })}</nav>
    </header>

    <form action="/manager-workspace/search" className={styles.search} id="manager-search" role="search"><Search /><label><strong>Find anything</strong><input aria-label="Find dealership record" placeholder="Vehicle, VIN, stock #, customer, RO, task or key tag" name="query" minLength={2} maxLength={100} required /></label><input name="workspaceContext" type="hidden" value="MANAGEMENT" /><input name="managerMode" type="hidden" value={mode} /><input name="returnTo" type="hidden" value={getManagerWorkspaceHref(mode)} /><button type="submit">Search</button></form>

    <FastRouteTabs mode={mode} />

    <section className={styles.modeIntro}><span><modeDefinition.icon /></span><div><small>{modeDefinition.eyebrow} mode</small><h2>{modeDefinition.label === "My Work" ? "Execute the next task." : modeDefinition.label === "COO" ? "Keep the dealership moving." : "Lead through the decisions that matter."}</h2><p>{modeDefinition.description}</p></div><b>{mode === "WORK" ? "Your actual authority" : mode === "COO" ? "Operational authority" : "Executive authority"}</b></section>

    {topAction ? <section className={styles.focus} id="manager-focus"><div><small>{mode === "CEO" ? "Highest-value decision" : mode === "COO" ? "Most important intervention" : "Do this next"}</small><h2>{topAction.title}</h2><p>{topAction.reason}</p><span>{topAction.subject} · {actionLabel(topAction)}</span></div><ManagerLink href={topAction.href} mode={mode}><small>{topAction.authority}</small>{topAction.action}<ArrowRight /></ManagerLink></section> : <section className={`${styles.focus} ${styles.clear}`} id="manager-focus"><CheckCircle2 /><div><small>Calm state</small><h2>No action currently requires this mode.</h2><p>Use another mode or open a focused workspace when you are ready.</p></div></section>}

    <ManagerExceptionBrief cards={commandBrief.exceptionCards} headline={commandBrief.headline} mode={mode} />

    {mode === "CEO" ? <CeoMode actions={modeActions} mode={mode} model={model} /> : mode === "COO" ? <CooMode actions={modeActions} density={density} mode={mode} model={model} setDensity={setDensity} /> : <WorkMode actions={modeActions} activeHat={activeHat} density={density} mode={mode} model={model} setActiveHat={setActiveHat} setDensity={setDensity} />}

    <footer className={styles.boundary}><ShieldCheck /><span><strong>Mode changes perspective—not authority.</strong> Every approval, customer authorization, repair action, QC decision, financial commitment, and release still checks the user’s actual permissions and the owning workflow.</span>{missingSources.length ? <b><AlertTriangle />Limited sources: {missingSources.join(", ")}</b> : <b><CheckCircle2 />All workspace sources connected</b>}</footer>
  </section>;
}

function MetricCard({ item }: { item: MetricItem }) { return <article className={item.attention ? styles.attention : ""}><item.icon /><span><small>{item.label}</small><strong>{item.value}</strong><em>{item.note}</em></span>{item.href ? <ChevronRight aria-hidden="true" /> : null}</article>; }

function Metrics({ items, mode }: { items: MetricItem[]; mode: ManagerMode }) { return <section className={styles.metrics} id="manager-summary">{items.map(item => item.href ? <ManagerLink href={item.href} key={item.label} mode={mode}><MetricCard item={item} /></ManagerLink> : <MetricCard item={item} key={item.label} />)}</section>; }

function ManagerExceptionBrief({ cards, headline, mode }: { cards: ManagerExceptionCard[]; headline: string; mode: ManagerMode }) {
  return <section className={styles.exceptionBrief} aria-label="Manager exception brief">
    <header><div><small>Exception brief</small><strong>{headline}</strong></div><ManagerLink href="/vehicles/coo-workbook" mode={mode}>Open COO workbook<ArrowRight /></ManagerLink></header>
    <div>{cards.map((card) => <ManagerLink href={card.href} key={card.id} mode={mode}>
      <article className={styles[card.tone]}>
        <span>{card.count}</span>
        <div><strong>{card.title}</strong><small>{card.detail}</small></div>
        <b>{card.actionLabel}<ArrowRight /></b>
      </article>
    </ManagerLink>)}</div>
  </section>;
}

function CeoMode({ actions, mode, model }: { actions: ManagerAction[]; mode: ManagerMode; model: ManagerWorkspaceModel }) { const h = model.health; return <><Metrics mode={mode} items={[{ icon: BadgeDollarSign, label: "Capital deployed", value: money(h.exposureCents), note: `${h.activeInventory} active units`, href: "/vehicles/reports" }, { icon: Clock3, label: "Aged exposure", value: money(h.agedExposureCents), note: "Inventory over 30 days", attention: h.agedExposureCents > 0, href: "/vehicles/control-tower?focus=AGING" }, { icon: ShieldCheck, label: "Decisions pending", value: h.approvals + h.reviews, note: `${h.approvals} approvals · ${h.reviews} reviews`, attention: h.approvals > 0, href: "/manager-review?scope=inventory&view=approvals" }, { icon: MessageSquareText, label: "Customer commitments", value: h.advisorAttention, note: `${h.activeRepairOrders} active repair orders`, attention: h.advisorAttention > 0, href: "/vehicles/advisor?inbox=1" }]} /><section className={styles.twoColumn}><ActionQueue actions={actions} eyebrow="Executive queue" empty="No executive decisions are waiting." mode={mode} title="Decisions that need your authority" /><section className={styles.brief}><header><div><strong>Executive brief</strong><small>A concise view of business risk and operating capacity.</small></div></header><dl><div><dt>Inventory at risk</dt><dd>{h.blocked + h.overdue}</dd></div><div><dt>Customer attention</dt><dd>{h.advisorAttention}</dd></div><div><dt>Parts dependencies</dt><dd>{h.waitingParts}</dd></div><div><dt>System execution failures</dt><dd>{h.failedCommands}</dd></div></dl><ManagerLink href="/reports" mode={mode}>Open management reports<ArrowRight /></ManagerLink></section></section></>; }

function CooMode({ actions, density, mode, model, setDensity }: { actions: ManagerAction[]; density: Density; mode: ManagerMode; model: ManagerWorkspaceModel; setDensity: (value: Density) => void }) { const h = model.health; return <><div className={styles.controls}><span>Workspace density</span><button aria-pressed={density === "CALM"} onClick={() => setDensity("CALM")} type="button">Calm</button><button aria-pressed={density === "HIGH_VOLUME"} onClick={() => setDensity("HIGH_VOLUME")} type="button">High volume</button><small>Calm shows only the most consequential interventions.</small></div><Metrics mode={mode} items={[{ icon: AlertTriangle, label: "Flow exceptions", value: h.blocked + h.overdue, note: `${h.blocked} blocked · ${h.overdue} overdue`, attention: h.blocked + h.overdue > 0, href: "/vehicles/control-tower?focus=EXCEPTIONS" }, { icon: Wrench, label: "Open repair orders", value: h.activeRepairOrders, note: `${h.advisorAttention} need customer action`, attention: h.advisorAttention > 0, href: "/vehicles/recon-repair-advisor" }, { icon: Boxes, label: "Parts dependencies", value: h.waitingParts, note: "Unresolved demand", attention: h.waitingParts > 0, href: "/vehicles/parts-operations?view=purchase-orders" }, { icon: UsersRound, label: "Management queue", value: h.approvals + h.reviews, note: "Approvals and reviews", attention: h.approvals + h.reviews > 0, href: "/manager-review?scope=inventory&view=approvals" }]} /><section className={styles.twoColumn}><ActionQueue actions={actions} eyebrow="Intervention queue" empty="Operations are flowing without a manager intervention." mode={mode} title="Needs intervention now" /><section className={styles.brief}><header><div><strong>Operating pulse</strong><small>Move directly to the team that needs help.</small></div></header><div><ManagerLink href="/vehicles/advisor" mode={mode}><MessageSquareText /><span><strong>Customer &amp; advisor</strong><small>{h.advisorAttention} commitments need attention</small></span><ChevronRight /></ManagerLink><ManagerLink href="/vehicles/recon-repair-advisor" mode={mode}><Wrench /><span><strong>Recon / repair advisor</strong><small>{h.activeRepairOrders} open repair orders</small></span><ChevronRight /></ManagerLink><ManagerLink href="/vehicles?workspace=inventory" mode={mode}><CarFront /><span><strong>Inventory flow</strong><small>{h.blocked + h.overdue} exceptions</small></span><ChevronRight /></ManagerLink><ManagerLink href="/vehicles/parts-operations?view=purchase-orders" mode={mode}><Boxes /><span><strong>Parts &amp; vendors</strong><small>{h.waitingParts} dependencies</small></span><ChevronRight /></ManagerLink></div></section></section></>; }

function WorkMode({ actions, activeHat, density, mode, model, setActiveHat, setDensity }: { actions: ManagerAction[]; activeHat: "ALL" | ManagerWorkHat; density: Density; mode: ManagerMode; model: ManagerWorkspaceModel; setActiveHat: (value: "ALL" | ManagerWorkHat) => void; setDensity: (value: Density) => void }) { const allCount = model.actions.filter(item => item.mode === "WORK").length; return <><div className={styles.workControls}><nav aria-label="Working hats">{hats.map(item => <button aria-pressed={activeHat === item.id} key={item.id} onClick={() => setActiveHat(item.id)} type="button"><item.icon />{item.label}<span>{item.id === "ALL" ? allCount : model.hats.find(hat => hat.id === item.id)?.count ?? 0}</span></button>)}</nav><div><button aria-pressed={density === "CALM"} onClick={() => setDensity("CALM")} type="button">Calm</button><button aria-pressed={density === "HIGH_VOLUME"} onClick={() => setDensity("HIGH_VOLUME")} type="button">High volume</button></div></div><Metrics mode={mode} items={[{ icon: ClipboardList, label: "My active work", value: allCount, note: "Across authorized hats" }, { icon: MessageSquareText, label: "Inbox", value: model.health.inbox, note: "Customer, management, and team", attention: model.health.inbox > 0, href: "/appointments?inbox=1" }, { icon: Clock3, label: "Overdue work", value: model.actions.filter(item => item.mode === "WORK" && item.overdue).length, note: "Personal follow-up", attention: model.actions.some(item => item.mode === "WORK" && item.overdue), href: "/tasks?focus=overdue" }, { icon: UserRoundCog, label: "Active hat", value: activeHat === "ALL" ? "All" : words(activeHat), note: "Authority remains task-specific" }]} /><ActionQueue actions={actions} eyebrow="Personal execution" empty="No active work is assigned in this hat." mode={mode} title="What I should do next" /></>; }

function ActionQueue({ actions, empty, eyebrow, mode, title }: { actions: ManagerAction[]; empty: string; eyebrow: string; mode: ManagerMode; title: string }) { return <section className={styles.queue} id="manager-action-queue"><header><div><small>{eyebrow}</small><strong>{title}</strong></div><b>{actions.length} shown</b></header>{actions.map((item, index) => <article key={item.id}><b>{index + 1}</b><i>{hatIcon(item.hat)}</i><div><small>{words(item.hat)} · {item.authority}</small><strong>{item.title}</strong><span>{item.subject}</span><p>{item.reason}</p></div><time className={item.overdue ? styles.overdue : ""}>{actionLabel(item)}</time><ManagerLink href={item.href} mode={mode}>{item.action}<ArrowRight /></ManagerLink></article>)}{!actions.length ? <p className={styles.empty}><CheckCircle2 />{empty}</p> : null}</section>; }
