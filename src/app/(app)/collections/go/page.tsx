import { redirect } from "next/navigation";

import { hasCollectionsPermission } from "@/features/collections/config/permissions";
import { requireCurrentUser } from "@/server/auth/current-user";

type Search = Promise<Record<string, string | string[] | undefined>>;

/** Backward-compatible entry point for saved menu and queue links. */
export default async function CollectionsGoPage({ searchParams }: { searchParams?: Search }) {
  const user = await requireCurrentUser();
  const to = ((await searchParams) ?? {}).to;
  redirect(to === "home" && hasCollectionsPermission(user, "VIEW") ? "/collections" : "/collections/queue");
}
