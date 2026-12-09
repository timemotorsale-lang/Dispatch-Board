import { ArrowRight, LockKeyhole, Store } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { getNavigationGroups, type NavigationItem } from "@/components/layout/navigation";
import { RETAIL_DMS_HREF } from "@/features/retail-dms/routes";
import { getRetailDmsAccess } from "@/server/retail-dms/access";
import { TimeMotorSalesLogo } from "@/components/brand/time-motor-sales-logo";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getDefaultLandingRoute, getPermittedWorkspaces } from "@/server/auth/navigation";
import { WebsiteLaunchLinks } from "@/features/website-console/launch-links";
import { getRetailIntelligenceScope } from "@/server/retail-dms/intelligence";
import { getWebsiteDestinations } from "@/features/website-console/destinations";

export default async function CommandCenterHomePage() {
  const user = await requireCurrentUser();
  if (!getPermittedWorkspaces(user).some((workspace) => workspace.key === "MANAGEMENT")) redirect(getDefaultLandingRoute(user));
  const retail: NavigationItem | null = await getRetailDmsAccess(user) ? {
    href: RETAIL_DMS_HREF, title: "Retail DMS", description: "Inventory, customers, deals, and sales paperwork.", icon: Store
  } : null;
  const showRetailScorecard = retail !== null && Boolean(await getRetailIntelligenceScope(user));
  const groups = getNavigationGroups(user)
    .map((group) => ({
      ...group,
      items: [
        ...(retail && group.label === "Operations" ? [retail] : []),
        ...group.items.filter((item) => item.href !== "/command-center")
      ]
    }))
    .filter((group) => group.items.length > 0);

  return (
    <div className="ccc-home-page">
      <header className="ccc-home-hero">
        <div>
          <TimeMotorSalesLogo className="ccc-home-hero-logo" decorative priority variant="horizontal-reversed" />
          <h1>Command Control Center</h1>
          <p>Select an operational console. Each console opens as a focused command center with its own navigation and a persistent path back here.</p>
        </div>
        <div>
          <span className="ccc-home-status"><i aria-hidden="true" />Enterprise shell active</span>
          {showRetailScorecard && <Link className="ccc-home-status" href="/command-center/retail">Retail performance</Link>}
          <WebsiteLaunchLinks destinations={getWebsiteDestinations(process.env)} />
        </div>
      </header>

      {groups.map((group) => (
        <section className="ccc-home-group" key={group.label}>
          <div className="ccc-home-group-heading">
            <span>{group.label}</span>
            <small>{group.label === "Operations" ? "Operational consoles" : group.label === "Planned" ? "Future command centers" : "Enterprise controls"}</small>
          </div>
          <div className="ccc-home-console-grid">
            {group.items.map((item) => {
              const Icon = item.icon;
              const content = (
                <>
                  <span className="ccc-home-console-icon"><Icon size={22} strokeWidth={1.8} /></span>
                  <span className="ccc-home-console-copy">
                    <strong>{item.title}</strong>
                    <small>{item.description}</small>
                  </span>
                  {item.disabled ? (
                    <span className="ccc-home-console-state ccc-home-console-planned"><LockKeyhole size={12} />Planned</span>
                  ) : (
                    <span className="ccc-home-console-state">{item.badge ?? "Open"}<ArrowRight size={13} /></span>
                  )}
                </>
              );

              return item.disabled ? (
                <article className="ccc-home-console-card ccc-home-console-card-disabled" key={item.href}>
                  {content}
                </article>
              ) : (
                <Link className="ccc-home-console-card" href={item.href} key={item.href}>
                  {content}
                </Link>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
