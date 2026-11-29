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
