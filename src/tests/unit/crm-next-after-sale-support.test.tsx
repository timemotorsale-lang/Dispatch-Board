import { describe, expect, it } from "vitest";
import { afterSaleActionHref, afterSaleActionId, afterSaleCustomerHref } from "@/features/crm-next/customer-work-categories";
import { ReturningCustomerWork } from "@/features/crm-next/returning-customer-work";
import { renderToStaticMarkup } from "@/tests/helpers/render-with-app-router";

describe("after-sale support tools", () => {
  it("opens customer-scoped note and task tools without a linked vehicle or manager rights", () => {
    const html = renderToStaticMarkup(<ReturningCustomerWork customerId="customer/a" sales={[]} vehicles={[]}
      access={{ repair: true, claim: true, warranty: false, note: true, task: true, case: false }} />);
    expect(html).toContain("<summary>Other issues</summary>");
    expect(html).toContain("Add internal note");
    expect(html).toContain("Create follow-up task");
    expect(html).toContain("customerId=customer%2Fa&amp;from=after-sale");
    expect(html).not.toContain("Ask a manager to log the warranty concern");
    expect(html).not.toContain("Log warranty concern");
    expect(html).not.toContain("Open support case");
    expect(html).toContain("Start service / repair");
    expect(html).toContain("Start insurance claim");
  });

  it("keeps customer actions usable while a manager has not selected a linked vehicle", () => {
    const html = renderToStaticMarkup(<ReturningCustomerWork customerId="customer/a" sales={[]} vehicles={[{ id: "v", label: "Linked vehicle" }]}
      access={{ repair: true, claim: true, warranty: true, note: true, task: true, case: true }} />);
    expect(html).toContain("Open support case");
    expect(html).toContain("Add internal note");
    expect(html).toContain("Choose a linked vehicle above to log a warranty concern.");
    expect(html).not.toContain("Start service / repair");
    expect(html).not.toContain("Start insurance claim");
  });

  it("keeps general concerns and warranty review distinct and returns to the exact customer tab", () => {
    const html = renderToStaticMarkup(<ReturningCustomerWork customerId="customer/a" sales={[]} vehicles={[]}
      access={{ repair: true, claim: true, warranty: true, case: true }} />);
    expect(html).toContain('href="/crm-next/actions/new-case?customerId=customer%2Fa&amp;from=after-sale"');
    expect(html).toContain('href="/crm-next/actions/new-case?customerId=customer%2Fa&amp;intent=warranty"');
    expect(afterSaleActionHref("new-task", "a/?")).toBe("/crm-next/actions/new-task?customerId=a%2F%3F&from=after-sale");
    expect(afterSaleCustomerHref("customer/a")).toBe("/crm-next/customers/customer%2Fa#previous-sale");
    expect(afterSaleActionId("send-text")).toBeUndefined();
    expect(afterSaleActionId("constructor")).toBeUndefined();
  });

  it("does not render an empty menu when all actions are unavailable", () => {
    const html = renderToStaticMarkup(<ReturningCustomerWork customerId="customer" sales={[]} vehicles={[]} />);
    expect(html).not.toContain("Other issues");
    expect(html).toContain("contact a service advisor");
    expect(html).toContain("contact claims staff");
  });
});
