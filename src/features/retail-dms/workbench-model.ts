import { dealDocumentHref, record } from "@/lib/deal-dashboard-enterprise";
import { isDealUnwindPending } from "@/lib/saved-deal-status";
import { cashCents, cashMoney, cashSaleFacts } from "@/lib/cash-retail-sale";
import type { SalesDocumentJacketView } from "@/server/sales-documents/service";

export function tradeWorksheet(snapshot: Record<string, unknown>, pathway: string) {
  if (pathway !== "retail-sale") return null;
  const facts = cashSaleFacts(snapshot["retail-sale:cashSaleFacts"]);
  const hasTrade = facts.tradeVehicle || facts.tradeVin || facts.tradeLienholder ||
    [facts.tradeAllowance, facts.tradePayoff].some(value => !/^(0+([.]0{1,2})?|)$/.test(value));
  if (!hasTrade) return null;
  const blockers: string[] = [];
  let equity: string | null = null;
  let allowanceLabel: string | null = null, payoffLabel: string | null = null;
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(facts.tradeVin)) blockers.push("Review the trade VIN.");
  try {
    const allowance = cashCents(facts.tradeAllowance), payoff = cashCents(facts.tradePayoff);
    allowanceLabel = cashMoney(allowance); payoffLabel = cashMoney(payoff);
    equity = cashMoney(allowance - payoff);
    if (payoff && !allowance) blockers.push("Record the trade allowance for this payoff.");
  } catch {
    blockers.push("Correct the saved trade amounts.");
  }
  return { vehicle: facts.tradeVehicle, vin: facts.tradeVin, equity, allowance: allowanceLabel, payoff: payoffLabel, blockers };
}

export function paperworkRows(jacket: SalesDocumentJacketView) {
  return jacket.checklist.map(item => {
    const proof = jacket.documents.find(d => d.type === item.id && d.source !== "GENERATED")
      ?? jacket.documents.find(d => d.type === item.id);
    const state = item.waiver ? "Waived" : item.notNeeded ? "Marked unnecessary"
      : item.workStatus?.status === "CORRECTION" ? "Needs correction"
      : item.workStatus?.status === "WAITING" ? "Waiting on documents"
      : item.ready ? (proof?.signed ? "Signed and reviewed" : "Reviewed")
      : proof?.source === "GENERATED" ? "Generated" : proof?.signed ? "Signed, awaiting review"
      : proof ? "Awaiting review" : item.required ? "Missing" : "Optional";
    return { id: item.id, label: item.label, state, note: item.workStatus?.note || item.blocker || "",
      needsAction: !item.notNeeded && !item.waiver && (Boolean(item.required && !item.ready) || item.workStatus?.status === "CORRECTION"),
      href: dealDocumentHref(jacket.id, item.id) };
  });
}

export type WorkbenchAction = { label: string; detail: string; href: string | null };
type ActionInput = { id: string; status: string; history: unknown; termsError: string;
  tradeBlocker?: string; packetError?: string; canReadPaperwork: boolean;
  jacketId?: string; rows: ReturnType<typeof paperworkRows> };

export function workbenchAction(input: ActionInput): WorkbenchAction {
  const editor = "/crm-next/deals/start?draftId=" + encodeURIComponent(input.id);
  if (["ARCHIVED", "LOST", "CANCELLED", "COMPLETED"].includes(input.status) || isDealUnwindPending(input.status, input.history)) {
    return { label: "Review deal history", detail: "Review the saved deal and its recorded changes.", href: "#deal-history" };
  }
  if (input.packetError) return { label: "Manager review", detail: input.packetError, href: null };
  if (input.termsError || input.tradeBlocker) return { label: "Review deal terms", detail: input.termsError || input.tradeBlocker || "", href: editor + "&section=terms" };
  const requirement = input.rows.find(row => row.needsAction);
  if (requirement) return { label: "Review " + requirement.label, detail: requirement.note || requirement.state, href: requirement.href };
  if (input.status === "SOLD" && !input.canReadPaperwork) return { label: "Paperwork handoff", detail: "Office staff with Sales Documents access can review the sold packet.", href: null };
  if (input.status === "SOLD") return { label: "Review sold paperwork", detail: "Open the recorded sale and its required documents.", href: "/sales-documents?draftId=" + encodeURIComponent(input.id) };
  return { label: "Resume saved deal", detail: "Continue the existing transaction in Deal Desk.", href: editor };
}

export function savedPromises(snapshot: Record<string, unknown>, pathway: string) {
  if (pathway !== "retail-sale") return null;
  const facts = record(snapshot[pathway + ":cashSaleFacts"]);
  return typeof facts.promises === "string" && facts.promises.trim()
    ? { text: facts.promises, due: typeof facts.promiseDue === "string" ? facts.promiseDue : "" } : null;
}


export function tradeReconciliationReminder(dealNumber: number, stock: string, trade: NonNullable<ReturnType<typeof tradeWorksheet>>) {
  if (!trade.equity || trade.blockers.length) return null;
  return { title: "Reconcile trade-in for deal #" + dealNumber,
    reason: ["Sale stock " + stock + ". Trade VIN " + trade.vin + ".",
      "Worksheet allowance " + trade.allowance + ", payoff " + trade.payoff + ", net equity " + trade.equity + ".",
      "Accounting: match the signed trade agreement, title and payoff evidence to the accounting entry. Record the source reference on this task."].join(" ") };
}
