import Link from "next/link";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getRepairKnowledge } from "@/server/diagnostics/repair-knowledge";
import { RepairKnowledgeView } from "@/features/diagnostics/repair-knowledge-view";

export default async function RepairKnowledgePage({ params }: { params: Promise<{ caseId: string }> }) {
  const user = await requireCurrentUser();
  const { caseId } = await params;
  const back = `/diagnostics/cases/${encodeURIComponent(caseId)}`;
  const result = await getRepairKnowledge(user, caseId).then(data => ({ data })).catch(() => ({ failed: true as const }));
  if ("failed" in result) return <section><h1>Repair knowledge</h1><p role="alert">Repair history could not be loaded. Please try again.</p><Link href={back}>Return to diagnostic case</Link></section>;
  if (result.data) return <RepairKnowledgeView data={result.data} back={back} />;
  return <section><h1>Repair knowledge</h1><p>Repair knowledge is unavailable for this case.</p><Link href="/diagnostics">Return to Diagnostics</Link></section>;
}
