import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { isMissingSettlementContractRegister } from "@/features/collections/server/settlement-schema";

const failure = (code: string, table: string) => new Prisma.PrismaClientKnownRequestError("test fixture", { code, clientVersion: "6.19.3", meta: { table } });

describe("settlement schema deployment guidance", () => {
  it("recognizes only the missing standalone contract register", () => {
    expect(isMissingSettlementContractRegister(failure("P2021", "public.CollectionContractOpening"))).toBe(true);
    expect(isMissingSettlementContractRegister(failure("P2021", "CollectionContractOpening"))).toBe(true);
    expect(isMissingSettlementContractRegister(failure("P2021", "public.CollectionAccount"))).toBe(false);
    expect(isMissingSettlementContractRegister(failure("P2022", "public.CollectionContractOpening"))).toBe(false);
    expect(isMissingSettlementContractRegister(new Error("P2021 public.CollectionContractOpening"))).toBe(false);
  });
});
