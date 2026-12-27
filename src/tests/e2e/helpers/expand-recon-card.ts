import type { Locator } from "@playwright/test";

export async function expandReconCard(card: Locator) {
  await card.waitFor({state:"visible"});
  const toggle = card.getByRole("button", { name: /^Expand / });
  if (await toggle.count()) await toggle.click();
}
