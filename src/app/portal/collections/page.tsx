import { notFound } from "next/navigation";

/** Public portal is deliberately unimplemented until the independent authentication,
 * entitlement and data-release review is approved. Never use staff sessions here. */
export default function CustomerCollectionsPortal() {
  notFound();
}
