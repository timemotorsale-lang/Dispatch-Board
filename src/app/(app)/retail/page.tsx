import { ArrowRight, CarFront, ClipboardList, ContactRound, FolderOpen, ListChecks } from "lucide-react";
import Link from "next/link";
import { RetailToday } from "@/features/retail-dms/retail-today";
import { RetailDispatchFollowUps } from "@/features/retail-dms/retail-dispatch-follow-ups";
import { notFound } from "next/navigation";

import { RETAIL_DMS_DESTINATIONS, RETAIL_DMS_HREF } from "@/features/retail-dms/routes";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { canOpenDocumentLibrary } from "@/server/document-library/permission-policy";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { canUseOwnDeals } from "@/server/policies/access";
import { getRetailDmsAccess } from "@/server/retail-dms/access";

import styles from "./retail.module.css";

export default async function RetailDmsPage() {
  const user = await requireCurrentUser(RETAIL_DMS_HREF);
  const access = await getRetailDmsAccess(user);
  if (!access) notFound();

  const crm = resolveCrmNextAccess(user);
  const grants = await createEnterpriseCommandRepository().listCapabilityGrants(user.id, access.organizationId);
  const inventoryAllowed = access.organizationId === INITIAL_ORGANIZATION.id &&
    [null, access.locationId].every(locationId => evaluateVehicleCapability({
      actor: user, capability: "INVENTORY_UNIT_VIEW", locationId, now: new Date(), grants
    }).allowed);
  const dealsAllowed = crm.allowed && canUseOwnDeals(user);
  const tools = [
    { title: "Inventory", icon: CarFront, href: RETAIL_DMS_DESTINATIONS.inventory, allowed: inventoryAllowed,
      detail: "Find a vehicle by stock number or VIN and check its readiness.",
      blocked: "The inventory list is not available for this account or organization." },
    { title: "Customers", icon: ContactRound, href: RETAIL_DMS_DESTINATIONS.customers, allowed: crm.allowed,
      detail: "Find a customer and continue from their existing record.",
      blocked: "Customer Console is not available for this account." },
    { title: "Deals", icon: ClipboardList, href: RETAIL_DMS_DESTINATIONS.deals, allowed: dealsAllowed,
      detail: "Resume a saved deal or start one from the existing deal desk.",
      blocked: crm.allowed ? "Deal access is restricted for this account." : "Customer Console must be available to open the deal desk." },
    { title: "Paperwork", icon: FolderOpen, href: RETAIL_DMS_DESTINATIONS.paperwork, allowed: canOpenDocumentLibrary(user),
      detail: "Open the existing deal jacket, capture documents, or review requirements.",
      blocked: "Sales Documents access is not assigned to this account." }
  ];

  return (
    <div className={styles.workspace}>
      <header className={styles.header}>
        <p className={styles.eyebrow}>Retail Today <span>Pilot</span></p>
        <h1>Retail DMS</h1>
        <p>Start where the sale is now. Open a saved record to see its current step and available actions.</p>
      </header>
      <RetailToday user={user} />
      <RetailDispatchFollowUps actor={user} />
      <nav aria-label="Retail DMS tools" className={styles.tools}>
        {tools.map(({ title, icon: Icon, href, allowed, detail, blocked }) => {
          const content = <>
            <Icon className={styles.icon} size={22} aria-hidden="true" />
            <span><strong>{title}</strong><small>{allowed ? detail : blocked}</small></span>
            {allowed && <ArrowRight className={styles.arrow} size={17} aria-hidden="true" />}
          </>;
          return allowed
            ? <Link className={styles.tool} href={href} key={title} prefetch={false}>{content}</Link>
            : <div className={styles.unavailable} key={title}>{content}</div>;
        })}
      </nav>
      {crm.allowed && <Link className={styles.leads} href={RETAIL_DMS_DESTINATIONS.leads} prefetch={false}>
        <ListChecks size={18} aria-hidden="true" /> Open Leads <ArrowRight size={16} aria-hidden="true" />
      </Link>}
    </div>
  );
}
