import Link from "next/link";
import type { AuthenticatedUser } from "@/server/auth/store";
import { getRetailIntelligenceScope } from "@/server/retail-dms/intelligence";

export async function RetailScorecardLink({ user }: { user: AuthenticatedUser }) {
  if (!(await getRetailIntelligenceScope(user))) return null;
  return <Link className="ccc-home-status" href="/command-center/retail">Retail performance</Link>;
}
