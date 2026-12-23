/** Only internal Command Center worksheet links are valid report returns. The account
 * page still authorizes the account and the report page independently authorizes reads. */
const SHEET_KEYS = {
  overview: [],
  operations: ["detail", "page"],
  portfolio: [],
  payments: ["period", "from", "to", "detail", "page"],
  performance: ["period", "from", "to", "staff", "page"],
  risk: ["riskFrom", "riskTo", "riskPage", "riskQ"],
} as const;

export function commandReportReturn(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 2048 || !(raw.startsWith("/collections?")||raw.startsWith("/collections/dashboard?"))) return null;
  try {
    const url = new URL(raw, "https://collections.invalid");
    if (url.origin !== "https://collections.invalid") return null;
    if(url.pathname==="/collections/dashboard"){
      if(url.searchParams.get("view")!=="Portfolio")return null;
      const safe=new URLSearchParams({view:"Portfolio"});
      for(const key of ["period","from","to","collector","aging","page"]){const value=url.searchParams.get(key);if(value&&value.length<=120)safe.set(key,value);}
      return "/collections/dashboard?"+safe.toString();
    }
    if(url.pathname!=="/collections")return null;
    const sheet = url.searchParams.get("sheet");
    if (!sheet || !Object.hasOwn(SHEET_KEYS, sheet)) return null;
    const safe = new URLSearchParams({ sheet });
    for (const key of SHEET_KEYS[sheet as keyof typeof SHEET_KEYS]) {
      const value = url.searchParams.get(key);
      if (value && value.length <= 200) safe.set(key, value);
    }
    return `/collections?${safe.toString()}${sheet === "risk" && url.hash === "#migration-evidence" ? url.hash : ""}`;
  } catch {
    return null;
  }
}

export function withCommandReturn(accountHref: string, reportHref: string) {
  const target = commandReportReturn(reportHref);
  if (!target || !accountHref.startsWith("/collections/accounts/")) return accountHref;
  const account = new URL(accountHref, "https://collections.invalid");
  if (account.origin !== "https://collections.invalid" || !account.pathname.startsWith("/collections/accounts/")) return accountHref;
  account.searchParams.set("reportReturn", target);
  return account.pathname + account.search + account.hash;
}
