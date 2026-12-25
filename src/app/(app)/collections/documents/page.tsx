import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { CustomFormTemplates } from "@/features/collections/ui/custom-form-templates";
import { ACCOUNT_FORM_CATALOG } from "@/features/collections/domain/account-form-catalog";
import styles from "@/features/collections/ui/collections.module.css";

export default async function CollectionsDocumentsPage() {
  await requireCollectionsPage("EDIT_SETTINGS");
  return <CollectionsFrame section="documents" compact title="Document management" description="Company templates, language editions, revision history and approval controls.">
    <CustomFormTemplates />
    <section className={styles.panel} aria-labelledby="legal-forms-heading">
      <h2 id="legal-forms-heading">Customer-facing form approval checklist</h2>
      <p>For each applicable form, upload the company-owned PDF for each supported language, record a review of the exact revision and verify account field mappings. Internal approval does not enable customer issuance.</p>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Form category</th><th>Form to prepare</th><th>Release prerequisite</th></tr></thead><tbody>{ACCOUNT_FORM_CATALOG.filter(form => form.destination.kind === "pending").map(form => <tr key={form.id}><td>{form.category}</td><th scope="row">{form.title}</th><td>{form.destination.kind === "pending" ? form.destination.reason : ""}</td></tr>)}</tbody></table></div>
    </section>
  </CollectionsFrame>;
}
