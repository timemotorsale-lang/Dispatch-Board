import { expect, type Page } from "@playwright/test";

const sections = {
  "Overview": null, "Bank & card accounts": "Banking", "Import statements": "Banking", "Reconcile accounts": "Banking", "Transfers": "Banking", "Allocations": "Banking",
  "Transactions": "Accounting", "Chart of accounts": "Accounting", "Journal entries": "Accounting", "Vendor balances": "Purchases", "Vendor invoice journals": "Purchases", "Inventory purchases": "Purchases", "Bills": "Purchases", "Purchase items": "Purchases",
  "Receipt inbox": "Accounting", "Invoices & balances": "Sales & Payments", "Payments & refunds": "Sales & Payments", "Funding & payouts": "Sales & Payments",
  "Account sign-off": "Close Center", "Month-end": "Close Center", "Period locks": "Close Center",
  "Trial balance": "Reports", "Balance sheet preview": "Reports", "Profit & loss preview": "Reports",
} as const;

export async function openAccountingSection(page: Page, name: keyof typeof sections) {
  const toggle = page.getByRole("button", { name: "Toggle accounting sidebar", exact: true });
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  const sidebar = page.getByRole("navigation", { name: "Accounting sections", exact: true });
  const category = sections[name];
  if (category) {
    const group = sidebar.getByRole("button", { name: category, exact: true });
    if (await group.getAttribute("aria-expanded") === "false") await group.click();
  }
  await sidebar.getByRole("button", { name, exact: true }).click();
}

export function assertIsolatedAccountingPreview() {
  const database = new URL(process.env.DATABASE_URL ?? "");
  const base = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "");
  const expectedPort = database.pathname === "/accounting_preview" ? "3216"
    : database.pathname === "/accounting_preview_run" ? "3218" : null;
  if (!expectedPort || database.hostname !== "127.0.0.1" || database.port !== "55439" ||
    base.protocol !== "http:" || base.hostname !== "127.0.0.1" || base.port !== expectedPort) {
    throw new Error("Use a matching isolated accounting database and local preview.");
  }
}
