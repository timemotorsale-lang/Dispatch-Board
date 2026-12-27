import { ErrorStateCard } from "@/components/ui/state-card";
import { VehicleIntakeWorkspace } from "@/features/inventory/vehicle-intake-workspace";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getVehicleIntake } from "@/server/inventory-unit/intake-service";
import { reconIntakeReturn } from "@/lib/recon-intake-return";
import { getInventoryUnitCreateOptions, getVehicleCosts } from "@/server/inventory-unit/service";

function intakeUnavailableMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("Vehicle capability required")) {
    return "Ask a manager to assign Edit acquisition intake in team management, directly to you or through your role's default functions, then reopen intake.";
  }
  if (message === "Authentication required.") {
    return "Sign in again to continue acquisition intake. Your vehicle record was not changed by this failed page load.";
  }
  return "The vehicle was created, but the compact acquisition intake could not finish loading. Return to the vehicle record or Inventory Lifecycle and retry intake from there.";
}

export default async function VehicleIntakePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<{ returnTo?: string | string[] }> }) {
  const user = await requireCurrentUser(), { id } = await params;
  const returnTo = reconIntakeReturn((await searchParams)?.returnTo, id);
  const model = await getVehicleIntake(user, id).catch((error: unknown) => ({ error }));
  if ("error" in model) {
    return (
      <div className="page-shell">
        <ErrorStateCard
          actions={[
            ...(returnTo ? [{ href: returnTo, label: "Return to vehicle check-in" }] : []),
            { href: `/vehicles/360/${encodeURIComponent(id)}`, label: "Open Vehicle Record" },
            { href: "/vehicles", label: "Open Inventory Lifecycle", tone: "secondary" }
          ]}
          eyebrow="Acquisition intake unavailable"
          message={intakeUnavailableMessage(model.error)}
          title="Couldn't open compact intake"
        />
      </div>
    );
  }
  const costs = await getVehicleCosts(user, id).catch(() => null);
  const options = returnTo && !model.unit && model.canManageInventory ? await getInventoryUnitCreateOptions(user).catch(() => null) : null;
  const establishmentOptions = options ? { locations: options.locations, users: [...options.users].sort((a, b) => Number(b.id === user.id) - Number(a.id === user.id)) } : undefined;
  return <VehicleIntakeWorkspace model={model} costs={costs ? JSON.parse(JSON.stringify(costs)) : null} reconReturnTo={returnTo} establishmentOptions={establishmentOptions} currentUserId={user.id} />;
}
