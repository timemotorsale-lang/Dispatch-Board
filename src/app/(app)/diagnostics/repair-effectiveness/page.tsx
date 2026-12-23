import Link from "next/link";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getRepairEffectiveness } from "@/server/diagnostics/repair-effectiveness";
import { RepairEffectivenessView } from "@/features/diagnostics/repair-effectiveness-view";

export default async function RepairEffectivenessPage({ searchParams }: { searchParams: Promise<Record<string,string|string[]|undefined>> }) {
  const user = await requireCurrentUser();
  const filters = await searchParams;
  const outcome = await getRepairEffectiveness(user, filters).then(model => ({model})).catch(() => ({failed:true as const}));
  if ("failed" in outcome) return <section><h1>Repair effectiveness</h1><p role="alert">Repair analytics could not be loaded. Try again or contact your manager.</p><Link href="/diagnostics">Back to diagnostics</Link></section>;
  if (outcome.model.state === "RESTRICTED") return <section><h1>Repair effectiveness</h1><p>Management access required for this report.</p><Link href="/diagnostics">Back to diagnostics</Link></section>;
  return <RepairEffectivenessView model={outcome.model}/>;
}
