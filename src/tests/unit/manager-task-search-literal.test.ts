import { describe, expect, it, vi } from "vitest";
import { searchTasks } from "@/server/services/task-search";
import type { AuthenticatedUser } from "@/server/auth/store";

const findMany = vi.hoisted(() => vi.fn().mockResolvedValue([]));
vi.mock("@/server/db/client", () => ({ prisma: { task: { findMany } } }));
const actor: AuthenticatedUser = { id: "manager", name: "Manager", email: "manager@local.test", isActive: true, roles: ["General Manager"], duties: { direct: [], roleDefaults: [], all: [] } };

describe("literal task search", () => {
  it("preserves task text containing status words and identifier hyphens", async () => {
    await searchTasks(actor, { query: "Newport RO-123 parts", literal: true });
    const where = findMany.mock.calls.at(-1)?.[0].where;
    expect(where.status).toBeUndefined();
    expect(where.AND).toHaveLength(3);
    expect(where.AND[0].OR).toContainEqual({ title: { contains: "Newport", mode: "insensitive" } });
    expect(where.AND[1].OR).toContainEqual({ id: { contains: "RO-123", mode: "insensitive" } });
    expect(where.AND[2].OR).toContainEqual({ title: { contains: "parts", mode: "insensitive" } });
  });
  it("keeps staff visibility restrictions and existing status-search behavior", async () => {
    await searchTasks({ ...actor, roles: ["Mechanic"] }, { query: "RO-123", literal: true });
    expect(findMany.mock.calls.at(-1)?.[0].where.OR).toContainEqual({ assignedUserId: actor.id });
    await searchTasks(actor, { query: "waiting on parts" });
    expect(findMany.mock.calls.at(-1)?.[0].where.status).toEqual({ in: ["WAITING_ON_PARTS"] });
  });
});
