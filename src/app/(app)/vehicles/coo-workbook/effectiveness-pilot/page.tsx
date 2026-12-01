import { CooEffectivenessPilotWorkbook } from "@/features/advisor/service-advisor-home";
import { getServiceAdvisorWorkspace } from "@/server/advisor-workspace/service";
import { requireCurrentUser } from "@/server/auth/current-user";

export default async function CooEffectivenessPilotPage({ searchParams }: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [user, query] = await Promise.all([requireCurrentUser(), searchParams]);
  const scope = new URLSearchParams();
  for (const key of ["workbookScope", "managerMode", "returnTo"]) {
    if (typeof query?.[key] === "string") scope.set(key, query[key]);
  }
  const model = await getServiceAdvisorWorkspace(user);

  return <CooEffectivenessPilotWorkbook initialSearch={scope.toString()} model={JSON.parse(JSON.stringify(model))} />;
}
