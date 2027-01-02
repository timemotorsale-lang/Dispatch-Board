import { CalendarDays, CarFront, ChevronRight, ClipboardList, ContactRound, FileText, ListChecks, Plus, UserPlus } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { RetailHomeSearch, RetailToolDirectory, RetailWorklist } from "@/features/retail-dms/retail-home";
import { ProductsWorkspace } from "@/features/retail-dms/products-workspace";
import { RETAIL_DMS_DESTINATIONS, RETAIL_DMS_HREF, RETAIL_FINANCE_PATHWAYS, type RetailDirectoryTool } from "@/features/retail-dms/routes";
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
import { inventoryAddHref } from "@/lib/inventory-add-navigation";
import { allowedInventoryAddLocations } from "@/server/inventory-unit/inventory-add-access";
import { retailClaimsTool } from "@/server/retail-dms/claims-navigation";
import styles from "./retail.module.css";

export default async function RetailDmsPage({ searchParams }: { searchParams?: Promise<{ view?: string; q?: string; area?: string; productsTab?: string }> }) {
  const [user, params] = await Promise.all([requireCurrentUser(RETAIL_DMS_HREF), searchParams]);
  const access = await getRetailDmsAccess(user);
  if (!access) notFound();

  const crm = resolveCrmNextAccess(user);
  const crmDeals = resolveCrmNextAccess(user, { ownDeals: true }).allowed && canUseOwnDeals(user);
  const area = crmDeals && (params?.area === "financing" || params?.area === "products") ? params.area : null;
  const [home, grants, pipeline, intake] = await Promise.all([
    readRetailHome(user, access, params?.view === "store", undefined, area ?? undefined),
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
  const inventoryAddAllowed = inventoryAllowed && (await allowedInventoryAddLocations(user, [access.locationId]).catch((): string[] => [])).length > 0;
  const inventoryHref = RETAIL_DMS_DESTINATIONS.inventory + "?" + new URLSearchParams({ locationId: access.locationId });
  const appointmentHref = "/appointments?view=board&localDate=" + home.date;
  const canSchedule = canCreateAppointment({ actor: user, locationAccess: home.calendar, ownerUserId: user.id });
  const areaHref = (name: string) => "/retail?" + new URLSearchParams({ area: name, ...(home.store ? { view: "store" } : {}) });
  const tools = [
    { title: "Leads", icon: ListChecks, href: RETAIL_DMS_DESTINATIONS.leads, allowed: pipeline?.organizationId === access.organizationId },
    { title: "Customers", icon: ContactRound, href: RETAIL_DMS_DESTINATIONS.customers, allowed: crm.allowed },
    { title: "Inventory", icon: CarFront, href: inventoryHref, allowed: inventoryAllowed },
    { title: "Deals", icon: ClipboardList, href: RETAIL_DMS_DESTINATIONS.deals, allowed: crmDeals },
    { title: "Financing", icon: ClipboardList, href: areaHref("financing"), allowed: crmDeals },
    { title: "Products & accessories", icon: ClipboardList, href: areaHref("products"), allowed: crmDeals },
    { title: "Paperwork", icon: FileText, href: RETAIL_DMS_DESTINATIONS.paperwork, allowed: canOpenDocumentLibrary(user) },
    { title: "Appointments", icon: CalendarDays, href: appointmentHref, allowed: Boolean(home.calendar) },
  ].filter(tool => tool.allowed);
  const shortcuts = [
    { title: "Start deal", icon: Plus, href: "/crm-next/deals/start?new=1", allowed: crmDeals, primary: true },
    { title: "Add prospect", icon: UserPlus, href: "/crm-next/pipeline?intake=1", allowed: intake?.organizationId === access.organizationId },
    { title: "Add inventory vehicle", icon: Plus, href: inventoryAddHref(access.locationId, true), allowed: inventoryAddAllowed },
    { title: "Find vehicle", icon: CarFront, href: inventoryHref + "&layout=detail", allowed: inventoryAllowed },
    { title: "Schedule visit", icon: CalendarDays, href: "/appointments?action=new&returnTo=%2Fretail", allowed: canSchedule },
  ].filter(tool => tool.allowed);
  const query = typeof params?.q === "string" ? params.q.trim().slice(0, 80) : "";
  const results = query ? await searchRetailHome(user, access, query, inventorySearchAllowed) : null;
  const rows = area === "financing" ? home.rows.filter(row => row.finance) : area === "products" ? home.rows.flatMap(row => row.productsHref
    ? [{ ...row, href: row.productsHref, action: "Open products", attention: false, next: "Review optional products on this deal" }] : []) : home.rows;
  const label = area === "financing" ? "Financing" : area === "products" ? "Products & accessories" : undefined;
  const claimsTool = retailClaimsTool(user, access.organizationId);
  const directory: RetailDirectoryTool[] = [...(claimsTool ? [claimsTool] : []), ...tools, ...shortcuts,
    ...(canViewFullBoard(user) ? [{ title: "My tasks", href: "/my-tasks" }] : []),
    ...(inventoryAllowed ? [{ title: "All inventory records", href: inventoryHref + "&view=all" }] : []),
    ...(home.calendar ? [{ title: "Appointment calendar", href: "/appointments?view=calendar" }] : [])];

  return <div className={styles.workspace}>
    <header className={styles.header}>
      <h1>Retail DMS</h1>
      <RetailHomeSearch key={query} query={query} store={home.store} />
      <nav className={styles.shortcuts} aria-label="Retail quick actions">{shortcuts.map(({ title, icon: Icon, href, primary }) =>
        <Link key={title} href={href} prefetch={false} className={primary ? styles.primary : undefined}><Icon size={17} aria-hidden="true" />{title}</Link>)}</nav>
    </header>
    <nav aria-label="Retail DMS tools" className={styles.launcher}>
      {(["Deals", "Financing", "Products & accessories", "Inventory", "Customers", "Paperwork"]).map(title => {
        const tool = tools.find(entry => entry.title === title);
        return tool && <Link key={title} href={tool.href} prefetch={false} aria-current={!results && label === title ? "page" : undefined}>{title}</Link>;
      })}
      <RetailToolDirectory tools={directory.map(({ title, href, keywords }) => ({ title, href, keywords }))} />
    </nav>
      {results ? <section className={styles.panel} aria-labelledby="retail-results">
        <div className={styles.panelHeader}><h2 id="retail-results">Search results</h2><Link href={home.store ? "/retail?view=store" : "/retail"}>Back to work</Link></div>
        <p className={styles.quiet}>{query.length < 2 ? "Enter at least two characters." : <>Results for <strong>{query}</strong></>}</p>
        {results.incomplete && <p className={styles.quiet} role="status">Some results could not be loaded.</p>}
        {query.length >= 2 && !results.groups.length && <p className={styles.quiet}>No matching records found in the available sources.</p>}
        {results.groups.map(group => <section key={group.label} className={styles.resultGroup}>
          <h3>{group.label}</h3>
          <ul>{group.rows.map(row => <li key={row.id}><Link href={row.href} prefetch={false}><strong>{row.title}</strong><small>{row.details}</small><ChevronRight size={16} aria-hidden="true" /></Link></li>)}</ul>
        </section>)}
      </section> : <>
        {area && <nav className={styles.areaLinks} aria-label={label + " shortcuts"}>
          <Link href={home.store ? "/retail?view=store" : "/retail"}>Back to work</Link>
          {area === "financing" && Object.entries(RETAIL_FINANCE_PATHWAYS).map(([pathway, name]) =>
            <Link key={pathway} prefetch={false} href={"/crm-next/deals/start?" + new URLSearchParams({ new: "1", pathway })}>Start {name.toLowerCase()}</Link>)}

        </nav>}
        {area === "products" ? <ProductsWorkspace key={home.store ? "store" : "mine"} initialTab={params?.productsTab} dealRows={rows} store={home.store} canSeeStore={home.canSeeStore} incomplete={home.incomplete} /> : <RetailWorklist key={area ?? "work"} rows={rows} date={home.date} viewerKey={access.userId + ":" + access.locationId}
          store={home.store} canSeeStore={home.canSeeStore} incomplete={home.incomplete} area={area ?? undefined} title={label} />}
      </>}
  </div>;
}
