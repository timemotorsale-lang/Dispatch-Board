import { expect, it } from "vitest";
import { accessoryQuoteSelection, accessoryQuoteTotal, readAccessoryQuote } from "@/lib/accessory-quote";

it("turns an accepted itemized quote into one exact accessory election", () => {
  const quote = [{ description: "Floor mats", amount: "79.99" }, { description: "Installation", amount: "40.01" }];
  expect(accessoryQuoteTotal(quote).total).toBe(12_000);
  expect(accessoryQuoteSelection(quote)).toEqual({ optionalAccessoryName: "Floor mats, Installation", optionalAccessoryPrice: "$120.00", optionalAccessorySelected: "true" });
});

it("drops malformed legacy rows and rejects incomplete and invalid prices", () => {
  expect(readAccessoryQuote([null, {}, { description: "Rack", amount: "120" }])).toEqual([{ description: "Rack", amount: "120" }]);
  for (const amount of ["", "$", "-3", "1.234"]) expect(() => accessoryQuoteTotal([{ description: "Rack", amount }])).toThrow();
});
