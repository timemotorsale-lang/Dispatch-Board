import { CalendarDays, CarFront, ChevronRight, ClipboardList, ContactRound, FileText, ListChecks, Plus, UserPlus } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { RetailHomeSearch, RetailWorklist } from "@/features/retail-dms/retail-home";
import { RETAIL_DMS_DESTINATIONS, RETAIL_DMS_HREF } from "@/features/retail-dms/routes";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { pipelineAccess } from "@/server/crm-next/pipeline-service";
import { canOpenDocumentLibrary } from "@/server/document-library/permission-policy";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { canCreateAppointment, canUseOwnDeals, canViewFullBoard } from "@/server/policies/access";
import { getRetailDmsAccess } from "@/server/retail-dms/access";
import { readRetailHome, searchRetailHome } from "@/server/retail-dms/home";
import styles from "./retail.module.css";

export default async function RetailDmsPage({ searchParams }: { searchParams?: Promise<{ view?: string; q?: string }> }) {
  const [user, params] = await Promise.all([requireCurrentUser(RETAIL_DMS_HREF), searchParams]);
  const access = await getRetailDmsAccess(user);
  if (!access) notFound();

  const crm = resolveCrmNextAccess(user);
  const crmDeals = resolveCrmNextAccess(user, { ownDeals: true }).allowed && canUseOwnDeals(user);
  const [home, grants, pipeline, intake] = await Promise.all([
    readRetailHome(user, access, params?.view === "store"),
    createEnterpriseCommandRepository().listCapabilityGrants(user.id, access.organizationId).catch(() => null),
    crm.allowed ? pipelineAccess(user).catch(() => null) : null,
    crm.allowed ? pipelineAccess(user, true).catch(() => null) : null,
  ]);
  const inventoryAllowed = grants !== null && access.organizationId === INITIAL_ORGANIZATION.id &&
    [null, access.locationId].every(locationId => evaluateVehicleCapability({
      actor: user, capability: "INVENTORY_UNIT_VIEW", locationId, now: new Date(), grants,
    }).allowed);
  const inventorySearchAllowed = inventoryAllowed && grants !== null &&
    [null, access.locationId].every(locationId => ["id", "inventoryNumber", "lifecycleStage", "year", "make", "model", "vin", "vehicleNumber", "stockNumber"].every(field =>
      evaluateVehicleCapability({ actor: user, capability: "INVENTORY_UNIT_VIEW", locationId, now: new Date(), grants, requestedFields: [field] }).allowed));
  const inventoryHref = RETAIL_DMS_DESTINATIONS.inventory + "?" + new URLSearchParams({ locationId: access.locationId });
  const appointmentHref = "/appointments?view=board&localDate=" + home.date;
  const canSchedule = canCreateAppointment({ actor: user, locationAccess: home.calendar, ownerUserId: user.id });
  const tools = [
    { title: "Leads", icon: ListChecks, href: RETAIL_DMS_DESTINATIONS.leads, allowed: pipeline?.organizationId === access.organizationId },
    { title: "Customers", icon: ContactRound, href: RETAIL_DMS_DESTINATIONS.customers, allowed: crm.allowed },
    { title: "Inventory", icon: CarFront, href: inventoryHref, allowed: inventoryAllowed },
    { title: "Deals", icon: ClipboardList, href: RETAIL_DMS_DESTINATIONS.deals, allowed: crmDeals },
    { title: "Paperwork", icon: FileText, href: RETAIL_DMS_DESTINATIONS.paperwork, allowed: canOpenDocumentLibrary(user) },
    { title: "Appointments", icon: CalendarDays, href: appointmentHref, allowed: Boolean(home.calendar) },
  ].filter(tool => tool.allowed);
  const shortcuts = [
    { title: "Start deal", icon: Plus, href: "/crm-next/deals/start?new=1", allowed: crmDeals, primary: true },
    { title: "Add prospect", icon: UserPlus, href: "/crm-next/pipeline?intake=1", allowed: intake?.organizationId === access.organizationId },
    { title: "Find vehicle", icon: CarFront, href: inventoryHref + "&layout=detail", allowed: inventoryAllowed },
    { title: "Schedule visit", icon: CalendarDays, href: "/appointments?action=new&returnTo=%2Fretail", allowed: canSchedule },
  ].filter(tool => tool.allowed);
  const query = typeof params?.q === "string" ? params.q.trim().slice(0, 80) : "";
  const results = query ? await searchRetailHome(user, access, query, inventorySearchAllowed) : null;

  return <div className={styles.workspace}>
    <div className={styles.utility}><RetailHomeSearch key={query} query={query} store={home.store} /></div>
    <header className={styles.header}>
      <h1>Retail DMS</h1>
      <nav className={styles.shortcuts} aria-label="Retail quick actions">{shortcuts.map(({ title, icon: Icon, href, primary }) =>
        <Link key={title} href={href} prefetch={false} className={primary ? styles.primary : undefined}><Icon size={17} aria-hidden="true" />{title}</Link>)}</nav>
    </header>
    <div className={styles.columns}>
      {results ? <section className={styles.panel} aria-labelledby="retail-results">
        <div className={styles.panelHeader}><h2 id="retail-results">Search results</h2><Link href={home.store ? "/retail?view=store" : "/retail"}>Back to work</Link></div>
        <p className={styles.quiet}>{query.length < 2 ? "Enter at least two characters." : <>Results for <strong>{query}</strong></>}</p>
        {results.incomplete && <p className={styles.quiet} role="status">Some results could not be loaded.</p>}
        {query.length >= 2 && !results.groups.length && <p className={styles.quiet}>No matching records found in the available sources.</p>}
        {results.groups.map(group => <section key={group.label} className={styles.resultGroup}>
          <h3>{group.label}</h3>
          <ul>{group.rows.map(row => <li key={row.id}><Link href={row.href} prefetch={false}><strong>{row.title}</strong><small>{row.details}</small><ChevronRight size={16} aria-hidden="true" /></Link></li>)}</ul>
        </section>)}
      </section> : <RetailWorklist rows={home.rows} date={home.date} viewerKey={access.userId + ":" + access.locationId}
        store={home.store} canSeeStore={home.canSeeStore} incomplete={home.incomplete} />}
      <nav aria-label="Retail DMS tools" className={styles.panel + " " + styles.tools}>
        <h2>Retail tools</h2>
        {tools.map(({ title, href, icon: Icon }) => <Link key={title} href={href} prefetch={false}><Icon size={18} aria-hidden="true" /><span>{title}</span><ChevronRight size={15} aria-hidden="true" /></Link>)}
        <details><summary>All tools</summary>
          {canViewFullBoard(user) && <Link href="/my-tasks">My tasks</Link>}
          {crmDeals && <Link href="/crm-next/deals/start?new=1">Deal Desk</Link>}
          {inventoryAllowed && <Link href={inventoryHref + "&view=all"}>All inventory records</Link>}
          {home.calendar && <Link href="/appointments?view=calendar">Appointment calendar</Link>}
        </details>
      </nav>
    </div>
  </div>;
}
