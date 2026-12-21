import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AccountWorkbook } from "@/features/collections/ui/account-workbook";
import { SECTION_SHEETS, sectionSheetFrom } from "@/features/collections/ui/account-views";
import { LogContactPanel } from "@/features/collections/ui/account-workspace";
import { contactPoints, contactPointLabel } from "@/features/collections/ui/contact-points";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const account = { id: "test", primaryPhone: "612-555-0100", primaryEmail: "billing@example.test", mailingAddress: "Main Street" };
const customer = { phoneNumber: "651-555-0101", email: "customer@example.test" };

describe("Collections account workbooks", () => {
  it.each(Object.keys(SECTION_SHEETS) as (keyof typeof SECTION_SHEETS)[])("shows one active sheet in %s", section => {
    const sheets = SECTION_SHEETS[section];
    const selected = sheets[1][0];
    const html = renderToStaticMarkup(<AccountWorkbook id={section} title={section} sheets={sheets} selected={selected} onSelect={() => {}} pages={Object.fromEntries(sheets.map(([key]) => [key, <p key={key}>{key}</p>]))} />);
    for (const [key] of sheets) {
      expect(html).toContain(`id="${section}-sheet-${key}" aria-selected="${key === selected}"`);
      expect(html).toContain(`id="${section}-page-${key}" aria-labelledby="${section}-sheet-${key}"${key === selected ? ">" : ' hidden=""'}`);
    }
    expect(sectionSheetFrom(section, "unsupported")).toBe(sheets[0][0]);
    expect(sectionSheetFrom(section, selected)).toBe(selected);
  });

  it("defaults to the relevant documented endpoint and offers other known main-customer endpoints", () => {
    for (const channel of ["CALL_OUT", "CALL_IN", "TEXT_OUT", "TEXT_IN", "VOICEMAIL"]) expect(contactPoints(channel, account, customer)).toEqual([account.primaryPhone, customer.phoneNumber]);
    for (const channel of ["EMAIL_OUT", "EMAIL_IN"]) expect(contactPoints(channel, account, customer)).toEqual([account.primaryEmail, customer.email]);
    expect(contactPoints("IN_PERSON", account, customer)).toEqual([]);
    expect(contactPointLabel("IN_PERSON")).toBeNull();
    expect(contactPoints("LETTER", account, customer)).toEqual([account.mailingAddress]);
    expect(contactPoints("CALL_OUT", account, { phoneNumber: "+1 (612) 555-0100" })).toEqual([account.primaryPhone]);
    expect(contactPoints("EMAIL_OUT", {}, customer)).toEqual([customer.email]);
    expect(contactPoints("TEXT_OUT", {}, null)).toEqual([]);
  });

  it("renders an email selection, not phone, for an email log", () => {
    const html = renderToStaticMarkup(<LogContactPanel d={{ account, customer }} initialChannel="EMAIL_OUT" />);
    expect(html).toContain("Email used");
    expect(html).toContain('value="billing@example.test" selected=""');
    expect(html).toContain('value="customer@example.test"');
    expect(html).not.toContain(account.primaryPhone);
    expect(html).toContain("Use a different email");
    expect(html).not.toContain("Actual contact detail used");
  });

  it("makes missing contact details explicit and does not require staff to invent one", () => {
    const html = renderToStaticMarkup(<LogContactPanel d={{ account: { id: "test" } }} initialChannel="TEXT_OUT" />);
    expect(html).toContain('value="" selected="">Not on file');
    expect(html).toContain("Use a different number");
    expect(html).not.toContain('name="contactPoint"');
  });

  it("offers save-and-next only for a scoped queue return", () => {
    const html = renderToStaticMarkup(<LogContactPanel d={{ account }} initialChannel="CALL_OUT" continuation={{ queue: "tab=WORK", candidateId: "other" }} />);
    expect(html).toContain("Save contact &amp; next");
    expect(renderToStaticMarkup(<LogContactPanel d={{ account }} initialChannel="CALL_OUT" continuation={{ queue: "tab=WORK", candidateId: null }} />)).toContain("Save contact &amp; return to queue");
    expect(renderToStaticMarkup(<LogContactPanel d={{ account }} initialChannel="CALL_OUT" />)).not.toContain("Save contact &amp;");
  });
});
