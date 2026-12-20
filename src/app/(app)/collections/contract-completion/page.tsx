import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { ContractCompletionScreen } from "@/features/collections/ui/contract-completion-screen";
import { getContractCompletion } from "@/features/collections/server/contract-completion";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";

export default async function ContractCompletionPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requireCollectionsPage("APPROVE_MONEY"), query = await searchParams;
  const value = (key: string) => typeof query[key] === "string" ? query[key] : undefined;
  const data = await getContractCompletion(actor, { source: value("source"), id: value("id"), search: value("search"), page: Number(value("page") ?? 1) });
  return <CollectionsFrame section="servicing" title="Contract completion" description="Review reconciled zero balances before future official payoff actions.">
    <ContractCompletionScreen key={`${data.source}:${data.id}:${data.selected?.fingerprint ?? "list"}:${data.selected?.latest?.id ?? "new"}`} data={data} />
  </CollectionsFrame>;
}
