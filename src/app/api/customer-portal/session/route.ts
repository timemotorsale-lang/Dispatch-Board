/** Public authentication endpoint reserved for a later, separately approved release.
 * No data, session token, invitation or credential is issued, even with staff cookies
 * or a mistyped deployment flag. No provider is invoked. */
function locked() { return new Response(null, { status: 404, headers: { "cache-control": "no-store" } }); }
export function GET() { return locked(); }
export function POST() { return locked(); }
