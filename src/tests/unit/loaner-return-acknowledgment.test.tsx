import { expect, it, vi } from "vitest";
import LoanerReturnAcknowledgment from "@/app/(print)/loaner-return-acknowledgment/page";
import { renderToStaticMarkup } from "@/tests/helpers/render-with-app-router";

const mocks = vi.hoisted(() => ({ read: vi.fn(), user: { id: "staff" } }));
vi.mock("@/server/auth/workflow-user", () => ({ getDealsUser: async () => mocks.user }));
vi.mock("@/server/deal-continuity/service", () => ({ readLoanerAcknowledgment: mocks.read }));

it("prints the official dealership identity alongside the saved loaner inspection", async () => {
  mocks.read.mockResolvedValue({ dealNumber: "1042", customer: "Test Renter", vehicle: "Test Vehicle",
    returnedAt: new Date("2026-12-10T18:00:00Z"), inspectedAt: new Date("2026-12-10T18:05:00Z"),
    inspection: { checks: { exterior: "ISSUE", interior: "OK", wheelsGlass: "OK", keys: "OK" }, notes: "Scrape at the rear bumper" } });
  const html = renderToStaticMarkup(await LoanerReturnAcknowledgment({ searchParams: Promise.resolve({ draftId: "deal", bookingId: "loaner" }) }));
  expect(mocks.read).toHaveBeenCalledWith(mocks.user, "deal", "loaner");
  expect(html).toContain("time-motor-sales-horizontal");
  expect(html).toContain("Time Motor Sales, Inc.");
  expect(html).toContain("1101 E. Lake Street, Minneapolis, MN 55407");
  expect(html).toContain('href="tel:+16127243631"');
  expect(html).toContain('href="https://timemotors.net"');
  expect(html).toContain('href="mailto:timemotorsale@gmail.com"');
  expect(html).toContain("Deal #1042");
  expect(html).toContain("Scrape at the rear bumper");
  expect(html).toContain("Renter signature");
});
