import { inventoryFeedAction, InventoryFeedConflict } from "@/server/inventory-transfer/feed-service";
import { exportFormats } from "@/lib/inventory-export";
import { InventoryExportConflict } from "@/server/inventory-transfer/export-review";
import { NextResponse } from "next/server";
import { activateImportedInventory } from "@/server/inventory-transfer/import-batches";
import { getCurrentUser } from "@/server/auth/current-user";
import { applyInventoryImport, exportInventory, inventoryTransferPreset, previewInventoryImport, readInventoryWorkbook, reviewWebsiteInventoryFeed } from "@/server/inventory-transfer/service";

export async function POST(request: Request) {
  try {
    if (Number(request.headers.get("content-length") ?? 0) > 3 * 1024 * 1024) return NextResponse.json({ error: "Transfer request is too large." }, { status: 413 });
    const body = await request.text();
    if (new TextEncoder().encode(body).length > 3 * 1024 * 1024) return NextResponse.json({ error: "Transfer request is too large." }, { status: 413 });
    const input = JSON.parse(body);
    const user = await getCurrentUser();
    const headers = { "Cache-Control": "no-store" };
    if (["preview-feed", "publish-feed", "withdraw-feed", "feed-history", "feed-connection", "list-transfer-presets", "save-transfer-preset"].includes(input.action)) {
      const origin = request.headers.get("origin");
      if (request.headers.get("sec-fetch-site") === "cross-site" || (origin && new URL(origin).host !== (request.headers.get("host") || new URL(request.url).host))) return NextResponse.json({ error: "Open this action from Dispatch Board." }, { status: 403, headers });
      if (input.action.endsWith("transfer-preset") || input.action === "list-transfer-presets") return NextResponse.json(await inventoryTransferPreset(user, input), { headers });
      return NextResponse.json(await inventoryFeedAction(user, input), { headers });
    }
    if (input.action === "read-workbook") return NextResponse.json(await readInventoryWorkbook(user, input), { headers });
    if (input.action === "preview-import") return NextResponse.json(await previewInventoryImport(user, input), { headers });
    if (input.action === "activate-imported-inventory") return NextResponse.json(await activateImportedInventory(user, input), { headers });
    if (input.action === "apply-import") return NextResponse.json(await applyInventoryImport(user, input), { headers });
    if (input.action === "preview-export") return NextResponse.json(await exportInventory(user, input), { headers });
    if (input.action === "preview-website-feed") return NextResponse.json(await reviewWebsiteInventoryFeed(user, input), { headers });
    if (input.action === "download-website-feed") {
      const file = await reviewWebsiteInventoryFeed(user, input, true);
      if (typeof file !== "string") throw new Error("Website feed did not generate a file.");
      return new Response(file, { headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Content-Disposition": 'attachment; filename="website-feed-review.json"' } });
    }
    if (input.action === "export") {
      const result = await exportInventory(user, input, true);
      if (!("file" in result) || !result.format) throw new Error("Export did not generate a file.");
      return new Response(result.file, { headers: { ...headers, "Content-Type": exportFormats[result.format].contentType, "Content-Disposition": `attachment; filename="inventory-${new Date().toISOString().slice(0, 10)}.${result.format}"` } });
    }
    return NextResponse.json({ error: "Choose a valid transfer action." }, { status: 400, headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Transfer failed.";
    const safe = error instanceof SyntaxError ? "Invalid transfer request." : message.includes("prisma.") ? "Data transfer is temporarily unavailable." : message;
    return NextResponse.json({ error: safe }, { status: error instanceof InventoryExportConflict || error instanceof InventoryFeedConflict ? 409 : message === "Authentication required." ? 401 : message.startsWith("Vehicle capability required") ? 403 : 400, headers: { "Cache-Control": "no-store" } });
  }
}
