import { SettingsWorkspaceNav } from "@/features/settings/settings-workspace-nav";
import { TeamManagementPanel } from "@/features/settings/team-management-panel";
import { StaffWorkflowAccess } from "@/features/settings/staff-workflow-access";
import { prisma } from "@/server/db/client";
import { requireCurrentUser } from "@/server/auth/current-user";
import { listPasswordRecoveryRequests } from "@/server/auth/password-recovery";
import { listStaffInvites } from "@/server/auth/staff-invite";
import {
  DELEGATED_MANAGER_DUTY_NAME,
  canGrantManagerPowers,
  canManageSettings
} from "@/server/policies/access";
import { getTeamManagementSnapshotForManager } from "@/server/services/team-management";
import { listTaskTemplatesForManager } from "@/server/services/task-template-service";

async function loadTeamManagementPageData(user: Awaited<ReturnType<typeof requireCurrentUser>>) {
  try {
    const [snapshot, templates, invites, recoveries] = await Promise.all([
      getTeamManagementSnapshotForManager(user),
      listTaskTemplatesForManager(user, { includeInactive: true }),
      listStaffInvites(user),
      listPasswordRecoveryRequests(user)
    ]);

    return {
      invites,
      recoveries,
      snapshot,
      templates,
      errorMessage: ""
    };
  } catch (error) {
    return {
      snapshot: null,
      invites: [],
      recoveries: [],
      templates: [],
      errorMessage:
        error instanceof Error ? error.message : "Unable to load team management right now."
    };
  }
}

export default async function TeamManagementSettingsPage() {
  const user = await requireCurrentUser();

  if (!canManageSettings(user)) {
    return (
      <section className="page-stack">
        <div className="page-copy">
          <span className="eyebrow">Protected settings</span>
          <h1>Team management</h1>
          <p>Only managers can add staff accounts, assign roles, or adjust duty coverage.</p>
        </div>

        <div className="notice notice-danger">
          <p>Manager access is required to open team management.</p>
        </div>
      </section>
    );
  }

  const { snapshot, templates, invites, recoveries, errorMessage } = await loadTeamManagementPageData(user);

  if (!snapshot) {
    return (
      <section className="page-stack">
        <div className="page-copy">
          <span className="eyebrow">Protected settings</span>
          <h1>Team management</h1>
          <p>The manager workspace is available, but the current team setup could not be loaded.</p>
        </div>

        <div className="notice notice-danger">
          <p>{errorMessage}</p>
        </div>
      </section>
    );
  }

  const workflowStaff = canGrantManagerPowers(user) ? await prisma.user.findMany({
    where: { isActive: true, userRoles: { none: { role: { name: "General Manager" } } } },
    select: { id: true, name: true, dealsRestricted: true, dealStatusRestricted: true, calendarRestricted: true },
    orderBy: { name: "asc" }
  }) : null;

  const visibleDutyCount = snapshot.duties.filter(
    (duty) => duty.name.trim().toLowerCase() !== DELEGATED_MANAGER_DUTY_NAME.toLowerCase()
  ).length;

  return (
    <section className="settings-workspace">
      <SettingsWorkspaceNav
        active="admin"
        counts={{
          duties: visibleDutyCount,
          roles: snapshot.roles.length,
          users: snapshot.users.length
        }}
      />

      <div className="settings-stage">
        <div className="page-copy settings-page-copy">
          <span className="eyebrow">Protected settings</span>
          <h1>Team management</h1>
          <p>
            Keep staff access, role coverage, duty ownership, and daily work templates clean enough
            for managers to update in one pass.
          </p>
        </div>

        <div className="settings-path">
          <span>Admin</span>
          <strong>Team management</strong>
        </div>

        {workflowStaff && <StaffWorkflowAccess staff={workflowStaff} />}
        <TeamManagementPanel
          canGrantManagerPowers={canGrantManagerPowers(user)}
          duties={snapshot.duties}
          initialInvites={invites}
          initialPasswordRecoveryRequests={recoveries}
          initialUsers={snapshot.users}
          roles={snapshot.roles}
          templates={templates}
        />
      </div>
    </section>
  );
}
