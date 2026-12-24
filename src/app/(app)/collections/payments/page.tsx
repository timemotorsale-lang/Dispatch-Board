import Link from "next/link";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { PaymentRegisterScreen } from "@/features/collections/ui/payment-register-screen";
import { getPaymentRegister, parseRegisterQuery } from "@/features/collections/server/payment-register";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { chicagoToday } from "@/features/collections/domain/money-dates";
import { CollectionsError } from "@/features/collections/config/permissions";
import styles from "@/features/collections/ui/collections.module.css";

export default async function PaymentRegisterPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requireCollectionsPage("VIEW");
  const today = chicagoToday();
  const query = parseRegisterQuery(await searchParams, today);
  let data: Awaited<ReturnType<typeof getPaymentRegister>>;
  try {
    data = await getPaymentRegister(actor, query);
  } catch (error) {
    if (!(error instanceof CollectionsError) || error.status !== 400) throw error;
    return <CollectionsFrame section="payments" title="Payments" compact>
      <p role="alert" className={styles.modeBanner}>{error.message} <Link href="/collections/payments">Return to today</Link></p>
    </CollectionsFrame>;
  }
  return <CollectionsFrame section="payments" title="Payments" compact actions={<Link className={styles.button} href="/collections/accounts">Find account</Link>}>
    <PaymentRegisterScreen data={data} today={today} />
  </CollectionsFrame>;
}
