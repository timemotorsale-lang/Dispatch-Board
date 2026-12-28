import { expect, type Locator } from "@playwright/test";

// Cold dev-server loads can render a card before React attaches its click handler.
// A visible identity or list row is not proof that the disclosure is expanded.
export async function expandReconCard(card: Locator) {
  await card.waitFor({state:"visible"});
  await expect(async () => {
    if (await card.getAttribute("data-expanded") !== "true") {
      await card.getByRole("button", { name: /^Expand / }).click({ timeout: 2500 });
    }
    await expect(card).toHaveAttribute("data-expanded", "true", { timeout: 2500 });
  }).toPass({ timeout: 30_000 });
}
