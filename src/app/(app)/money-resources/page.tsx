import { requireCurrentUser } from "@/server/auth/current-user";
import { MoneyResourcesWorkbench } from "@/features/money-resources/workbench";

export default async function MoneyResourcesPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  await requireCurrentUser();
  const query = await searchParams ?? {};
  const value = (key: string) => typeof query[key] === "string" ? query[key] as string : "";
  return <MoneyResourcesWorkbench key={`${value("partPurchaseOrderId")}:${value("action")}:${value("date")}:${value("repairOrderId")}:${value("vehicleId")}`} vehicleId={value("vehicleId")} repairOrderId={value("repairOrderId")} initialDate={value("date")} initialAction={value("action")} partPurchaseOrderId={value("partPurchaseOrderId")} />;
}
