import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDefaultLandingRoute, isRoutePermittedForUser, resolvePostLoginRoute } from "@/server/auth/navigation";
import type { AuthenticatedUser } from "@/server/auth/store";
import { getAppBreadcrumb } from "@/components/layout/app-topbar-breadcrumbs";
import { dispatchBoardReturnHref } from "@/components/layout/navigation";
import { canReturnToTmsRecon } from "@/server/auth/tms-recon-return";

const readAllowed = vi.hoisted(() => vi.fn());
vi.mock("@/server/tms-recon/read-service", () => ({ canReadTmsReconBoard: readAllowed }));

let pathname = "/vehicles";
let query = new URLSearchParams();
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => query
}));

import { AppShell } from "@/components/layout/app-shell";

function user(roles: string[]): AuthenticatedUser {
  return { id: "u-1", name: "Test User", email: "test@example.test", isActive: true,
    roles, duties: { direct: [], roleDefaults: [], all: [] } };
}

describe("TMS Shop &amp; Recon independent navigation", () => {
  beforeEach(() => {
    pathname = "/vehicles";
    query = new URLSearchParams();
    readAllowed.mockReset();
  });

  it.each(["General Manager", "Mechanic", "Service Advisor", "Operations Coordinator"])(
    "renders no board link without the server-verified grant for %s", (role) => {
      const markup = renderToStaticMarkup(<AppShell user={user([role])}><section>Existing workspace</section></AppShell>);
      expect(markup).not.toContain('href="/recon-board"');
      expect(markup).toContain("Existing workspace");
    }
  );

  it.each(["General Manager", "Mechanic", "Service Advisor", "Operations Coordinator"])(
    "renders board links in desktop and mobile navigation for eligible %s", (role) => {
      const markup = renderToStaticMarkup(<AppShell tmsReconNavigation user={user([role])}><section>Existing workspace</section></AppShell>);
      expect(markup.match(/aria-label="TMS Shop &amp; Recon"/g)).toHaveLength(2);
      expect(markup.match(/href="\/recon-board"/g)).toHaveLength(2);
    }
  );

  it("retains the direct mobile link in standalone Sales", () => {
    pathname = "/sales";
    const markup = renderToStaticMarkup(<AppShell tmsReconNavigation user={user(["General Manager"])}><section>Sales</section></AppShell>);
    expect(markup).toContain('aria-label="TMS Shop &amp; Recon"');
    expect(markup).toContain('href="/recon-board"');
  });

  it("preserves existing landing defaults and keeps the independent board free of Classic advisor navigation", () => {
    const advisor = user(["Service Advisor"]);
    pathname = "/recon-board";
    const markup = renderToStaticMarkup(<AppShell preferredWorkspace="ADVISOR" tmsReconNavigation user={advisor}><section>Recon board</section></AppShell>);
    expect(markup).not.toContain("app-frame-console-sidebar");
    expect(markup).not.toContain('aria-label="Advisor Workspace navigation"');
    expect(markup).not.toContain('aria-label="Return to Advisor workspace"');
    expect(markup).toContain("TMS Shop &amp; Recon");
    expect(markup.match(/aria-label="TMS Shop &amp; Recon"[^>]*aria-current="page"/g)).toHaveLength(2);
    expect(getDefaultLandingRoute(advisor)).toBe("/vehicles/advisor");
    expect(getAppBreadcrumb(pathname, "overview", true, "home")).toEqual([{ label: "TMS Shop & Recon" }]);
  });

  it("requires the optional server-verified grant to preserve exact board return targets", () => {
    const manager = user(["General Manager"]);
    const mechanic = user(["Mechanic"]);
    const coordinator = user(["Operations Coordinator"]);
    for (const actor of [manager, mechanic, coordinator]) {
      const fallback = roleFallback(actor);
      expect(isRoutePermittedForUser(actor, "/recon-board")).toBe(false);
      expect(resolvePostLoginRoute(actor, "/recon-board")).toBe(fallback);
      expect(resolvePostLoginRoute(actor, "/recon-board?lane=customer", null, true)).toBe("/recon-board?lane=customer");
      expect(resolvePostLoginRoute(actor, "/recon-board/tv", null, true)).toBe("/recon-board/tv");
      for(const route of ["/recon-board/performance?days=90","/recon-board/alerts","/recon-board/communications","/recon-board/settings","/recon-board/dispatch","/recon-board/vendors"]){
        expect(resolvePostLoginRoute(actor,route,null,true)).toBe(route);
        expect(resolvePostLoginRoute(actor,route)).toBe(fallback);
      }
      for (const unsafe of ["//evil/recon-board", "/recon-board\\evil", "/recon-board/../administration", "/recon-boardx", "/recon-board/unknown"]) {
        expect(resolvePostLoginRoute(actor, unsafe, null, true)).toBe(fallback);
      }
      expect(resolvePostLoginRoute({ ...actor, mustChangePassword: true }, "/recon-board", null, true)).toBe("/settings/password");
    }
    expect(dispatchBoardReturnHref(manager, "/recon-board?lane=customer", null, true)).toBe("/recon-board?lane=customer");
    expect(dispatchBoardReturnHref(manager, "/recon-board?", null)).toBe("/manager-workspace");
  });

  it("performs an independent read-access check only for valid board return links and fails closed", async () => {
    const actor = user(["Mechanic"]);
    readAllowed.mockResolvedValue(true);
    expect(await canReturnToTmsRecon(actor, "/vehicles")).toBe(false);
    expect(await canReturnToTmsRecon(actor, "/recon-board/../vehicles")).toBe(false);
    expect(await canReturnToTmsRecon(actor, "/recon-boardx")).toBe(false);
    expect(readAllowed).not.toHaveBeenCalled();
    expect(await canReturnToTmsRecon(actor, "/recon-board?lane=customer")).toBe(true);
    expect(readAllowed).toHaveBeenCalledWith(actor);
    readAllowed.mockResolvedValueOnce(false);
    expect(await canReturnToTmsRecon(actor, "/recon-board/tv")).toBe(false);
    readAllowed.mockRejectedValueOnce(new Error("Unavailable"));
    expect(await canReturnToTmsRecon(actor, "/recon-board")).toBe(false);
  });
});

function roleFallback(actor: AuthenticatedUser) {
  return actor.roles.includes("General Manager") ? "/manager-workspace" : "/time-attendance";
}
