import { describe, expect, it, vi } from "vitest";
import { readBoundedMigrationForm } from "@/server/migration/bounded-multipart";

describe("migration upload body limit", () => {
  it("rejects an oversized chunked request without relying on content-length", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(20)); }, cancel });
    const request = new Request("https://test.example.test/upload", { method:"POST", body:stream, duplex:"half" } as RequestInit & { duplex: "half" });
    await expect(readBoundedMigrationForm(request,10)).rejects.toMatchObject({status:413});
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("parses a bounded multipart form with an original workbook", async () => {
    const form = new FormData();
    form.set("receiptId","fixture-receipt"); form.set("file",new File(["fixture"],"All Customers.xlsx"));
    const request = new Request("https://test.example.test/upload",{method:"POST",body:form});
    const result = await readBoundedMigrationForm(request,4096);
    expect(result.get("receiptId")).toBe("fixture-receipt");
    expect((result.get("file") as File).name).toBe("All Customers.xlsx");
  });
});
