import Link from "next/link";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { getContractOpenings } from "@/features/collections/server/contract-opening";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { ContractOpeningsScreen } from "@/features/collections/ui/contract-openings-screen";
import styles from "@/features/collections/ui/collections.module.css";

export default async function OpeningsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCollectionsPage("APPROVE_MONEY");
  const query = await searchParams;
  const value = (key: string) => typeof query[key] === "string" ? query[key] : "";
  const data = await getContractOpenings(user, { customer: value("customer"), vehicle: value("vehicle"), customerId: value("customerId"), vehicleId: value("vehicleId"), openingId: value("opening"), reference: value("reference"), page: Number(value("page")) });
  return <CollectionsFrame section="servicing" title="Open signed contract" description="Record new signed agreements independently of a DealerCenter import. These are internal shadow contracts, not authoritative balances or payment accounts." actions={<Link href="/collections/servicing" className={styles.button}>Back to servicing</Link>}><ContractOpeningsScreen data={data} /></CollectionsFrame>;
}
