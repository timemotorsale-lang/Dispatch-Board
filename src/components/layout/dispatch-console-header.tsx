"use client";

import { ArrowRight, Layers3, Search } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";

import type { AuthenticatedUser } from "@/server/auth/store";
import {
  canOpenDispatchBoard,
  getWorkspaceDefinition,
  resolveWorkspaceForPath,
  type WorkspaceKey
} from "@/server/auth/navigation";
import { isManager } from "@/server/policies/access";
import { CRM_NEXT_CUSTOMERS_HREF } from "@/features/crm/crm-route-authority";

import { getNavigationItemsForPath, isDispatchBoardSurface, withDispatchBoardReturn } from "./navigation";
import { searchWorkflowFinder } from "./workflow-finder-registry";

type DispatchConsoleHeaderProps = {
  preferredWorkspace?: WorkspaceKey | null;
  user: AuthenticatedUser;
};

const consoleCopy: Array<{ description: string; path: string; title: string }> = [
  { path: "/my-tasks", title: "My Tasks", description: "Your assigned work and next actions" },
  { path: "/tasks", title: "Tasks", description: "Search, organize, and manage Dispatch work" },
  { path: "/projects", title: "Projects", description: "Coordinate operational projects and work areas" },
  { path: "/appointments", title: "Appointments", description: "Manage the appointment schedule and commitments" },
  { path: "/vehicles", title: "Vehicles", description: "Operate vehicle records and readiness workflows" },
  { path: "/diagnostics", title: "Diagnostics", description: "Prioritize and execute technician diagnostic cases" },
  { path: CRM_NEXT_CUSTOMERS_HREF, title: "Customers", description: "Manage Customer records and connected work" },
  { path: "/manager-review", title: "Manager Review", description: "Review approvals, exceptions, and escalations" },
  { path: "/staff", title: "Team", description: "Manage team duties and execution context" },
  { path: "/activity", title: "Activity", description: "Review recorded Dispatch events and updates" }
];

function getConsoleCopy(pathname: string, live: boolean) {
  if (pathname === "/board") {
    return live
      ? { title: "Live Board", description: "See team activity and live operations" }
      : { title: "Dispatch Overview", description: "Today’s operating command" };
  }

  return consoleCopy.find((entry) => pathname === entry.path || pathname.startsWith(`${entry.path}/`)) ?? {
    title: "Dispatch Board",
    description: "Time Motor Sales operating console"
  };
}

function isActiveDestination(pathname: string, live: boolean, href: string) {
  const baseHref = href.split(/[?#]/, 1)[0];

  if (href === "/board") return pathname === "/board" && !live;
  if (href.startsWith("/board?view=live")) return pathname === "/board" && live;
  return pathname === baseHref || pathname.startsWith(`${baseHref}/`);
}

function WorkflowReviewLauncher() {
  const [query, setQuery] = useState("");
  const normalizedQuery = query.trim().toLowerCase();
  const matches = useMemo(() => {
    return searchWorkflowFinder(normalizedQuery);
  }, [normalizedQuery]);

  return (
    <div className="dispatch-workflow-review-launcher">
      <label>
        <Search aria-hidden="true" size={15} />
        <span className="sr-only">Find workflow or tool</span>
        <input
          aria-label="Find workflow or tool"
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Find workflow or tool..."
          value={query}
        />
        <b>Live</b>
      </label>
      <div className="dispatch-workflow-review-results" role="listbox">
        <header>
          <strong>{normalizedQuery ? "Matching workflows" : "Workflow finder"}</strong>
          <small>{normalizedQuery ? `${matches.length} shown` : "Type a task, tool, or workflow name"}</small>
        </header>
        {matches.length ? matches.map((workflow) => {
          const content = (
            <>
              <span><strong>{workflow.title}</strong><b data-status={workflow.status}>{workflow.status}</b></span>
              <i>{workflow.category}</i>
              <small>{workflow.description}</small>
              <em>{workflow.prerequisite}</em>
            </>
          );
          return workflow.href ? (
            <Link aria-selected="false" href={workflow.href} key={workflow.title} role="option">
              {content}
              <ArrowRight aria-hidden="true" size={14} />
            </Link>
          ) : (
            <span aria-selected="false" className="dispatch-workflow-review-disabled" key={workflow.title} role="option">
              {content}
            </span>
          );
        }) : (
          <p>{normalizedQuery ? "No workflow match yet. Try “workbook,” “parts,” “approval,” “diagnosis,” “claim,” or “appointment.”" : "Search by task or workflow, like workbook, parts, approval, diagnosis, claim, appointment, or repair."}</p>
        )}
      </div>
    </div>
  );
}

export function DispatchConsoleHeader({ preferredWorkspace, user }: DispatchConsoleHeaderProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const live = pathname === "/board" && searchParams.get("view") === "live";
  const boardDate = searchParams.get("date");
  const department = searchParams.get("department");

  return <DispatchConsoleHeaderView boardDate={boardDate} department={department} live={live} pathname={pathname} preferredWorkspace={preferredWorkspace} returnTo={searchParams.get("returnTo")} user={user} />;
}

export function DispatchConsoleHeaderView({
  boardDate,
  department = null,
  live,
  pathname,
  preferredWorkspace,
  returnTo = null,
  user
}: DispatchConsoleHeaderProps & {
  boardDate: string | null;
  department?: string | null;
  live: boolean;
  pathname: string;
  returnTo?: string | null;
}) {
  const dateQuery = boardDate ? `date=${encodeURIComponent(boardDate)}` : "";
  const items = getNavigationItemsForPath(user, pathname, preferredWorkspace);
  const boardSurface = isDispatchBoardSurface(pathname);
  const dispatchHref = withDispatchBoardReturn(dateQuery ? `/board?${dateQuery}` : "/board", boardSurface ? returnTo : null);
  const activeItem = items.find((item) => {
    if (!isActiveDestination(pathname, live, item.href)) return false;
    const expectedDepartment = item.activeQuery?.department;
    return expectedDepartment === undefined || (expectedDepartment === null ? !department : expectedDepartment === department);
  });
  const workspaceItem = activeItem?.href === "/board" ? null : activeItem;
  const copy = workspaceItem && ["Sales", "Marketing", "Advertising"].includes(workspaceItem.title)
    ? { title: workspaceItem.title, description: workspaceItem.description }
    : getConsoleCopy(pathname, live);
  const workspace = resolveWorkspaceForPath(user, pathname, preferredWorkspace);
  const workspaceDefinition = getWorkspaceDefinition(workspace);
  const roleWorkspace = workspace !== "MANAGEMENT" && (!boardSurface || !canOpenDispatchBoard(user));
  const canOpenManagerWorkspace = isManager(user);
  const roleCopy = workspace === "TECHNICIAN" && pathname === "/my-tasks/available"
    ? { title: "Available Work", description: "Eligible work ready for you to claim" }
    : workspace === "TECHNICIAN" && pathname.startsWith("/diagnostics")
      ? { title: "Diagnostics & Tools", description: "Guided diagnostic support for assigned work" }
      : workspace === "TECHNICIAN"
        ? { title: "My Work", description: "Your assigned repairs and next actions" }
        : activeItem
          ? { title: activeItem.title, description: activeItem.description }
          : { title: workspaceDefinition.label, description: workspaceDefinition.description };
  const isDiagnosticsPartsOrdering = pathname === "/diagnostics/parts-ordering";
  const diagnosticsReturnHref = returnTo ?? "/diagnostics/labor-guide";

  const getWorkspaceHref = (href: string) => {
    const dated = href.startsWith("/board?view=live") ? `/board?${["view=live", dateQuery].filter(Boolean).join("&")}`
      : !dateQuery || href.includes("date=") ? href : `${href}${href.includes("?") ? "&" : "?"}${dateQuery}`;
    return withDispatchBoardReturn(dated, boardSurface ? returnTo : null);
  };

  return (
    <header className="dispatch-console-header dispatch-console-header-with-launcher">
      <div className="dispatch-console-title">
        <h1>{roleWorkspace ? roleCopy.title : copy.title}</h1>
        <p>{roleWorkspace ? roleCopy.description : copy.description}</p>
      </div>
      <div className="dispatch-console-header-actions">
        <WorkflowReviewLauncher />
        {canOpenManagerWorkspace ? (
          <Link className="dispatch-workspace-launcher" href="/manager-workspace">
            <Layers3 aria-hidden="true" size={16} />
            <span><strong>Workspace Launcher</strong><small>CEO · COO · My Work</small></span>
          </Link>
        ) : null}
      </div>
      {roleWorkspace ? (
        <nav aria-label={`${workspaceDefinition.label} navigation`} className="dispatch-console-tabs">
          <Link href={workspaceDefinition.landingRoute}>{workspaceDefinition.label}</Link>
          <span aria-hidden="true" className="dispatch-console-tab-separator">/</span>
          <Link aria-current="page" className="active" href={pathname}>
            {roleCopy.title}
          </Link>
        </nav>
      ) : (
        isDiagnosticsPartsOrdering ? (
          <nav aria-label="Diagnostics parts ordering navigation" className="dispatch-console-tabs">
            <Link className="dispatch-console-return-link" href={diagnosticsReturnHref}>Return to labor guide</Link>
            <span aria-hidden="true" className="dispatch-console-tab-separator">/</span>
            <Link href="/diagnostics">Diagnostics</Link>
            <span aria-hidden="true" className="dispatch-console-tab-separator">/</span>
            <Link aria-current="page" className="active" href={pathname}>Parts ordering</Link>
          </nav>
        ) : (
          <nav aria-label="Dispatch console" className="dispatch-console-tabs">
            {canOpenManagerWorkspace ? (
              <>
                <Link href="/command-center">CCC Home</Link>
                <span aria-hidden="true" className="dispatch-console-tab-separator">/</span>
              </>
            ) : null}
            <Link
              aria-current={!workspaceItem ? "page" : undefined}
              className={!workspaceItem ? "active dispatch-console-root" : "dispatch-console-root"}
              href={dispatchHref}
            >
              Dispatch Board <small>Live</small>
            </Link>
            {workspaceItem ? (
              <>
                <span aria-hidden="true" className="dispatch-console-tab-separator">/</span>
                <Link aria-current="page" className="active" href={getWorkspaceHref(workspaceItem.href)}>
                  {workspaceItem.title}
                </Link>
              </>
            ) : null}
          </nav>
        )
      )}
    </header>
  );
}
