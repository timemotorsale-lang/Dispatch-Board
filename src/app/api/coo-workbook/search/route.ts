import { NextResponse } from "next/server";
import { searchCollectionsPayments } from "@/server/advisor-workspace/payment-search";
import { getCurrentUser } from "@/server/auth/current-user";
import { buildWorkbookSearchHistory } from "@/server/advisor-workspace/service";
import { currentWorkdayBoardDate } from "@/server/services/workday-workbook";

export async function GET(request: Request) {
  const actor = await getCurrentUser();
  if (!actor?.isActive) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const query = (params.get("q") ?? "").trim();
  const page = Number(params.get("page") ?? 0);
  if (!Number.isSafeInteger(page) || page < 0 || page > 100000) return NextResponse.json({ error: "Invalid page." }, { status: 400 });
  if (query.length < 2 || query.length > 160) return NextResponse.json({ error: "Enter 2–160 characters." }, { status: 400 });
  try {
    const [history, payments] = await Promise.all([
      buildWorkbookSearchHistory(actor, currentWorkdayBoardDate(), query, page),
      searchCollectionsPayments(actor, query, page).then(items => ({ items, error: false })).catch(() => ({ items: [], error: true }))
    ]);
    const results = [...history, ...payments.items];
    const counts = new Map<string, number>();
    const items = results.filter(item => {
      const source = item.kind === "Workbook receipt" ? "receipt" : item.id.split("-")[1];
      const count = (counts.get(source) ?? 0) + 1;
      counts.set(source, count);
      return count <= 30;
    }).sort((a, b) => Number(b.kind === "Workbook receipt") - Number(a.kind === "Workbook receipt"));
    return NextResponse.json({ items, limited: results.length > items.length, paymentSearchUnavailable: payments.error }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "History search unavailable." }, { status: 503 });
  }
}
