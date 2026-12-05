import { notFound } from "next/navigation";
import { renderVendorProfile, type VendorPageQuery } from "@/features/vendors/render-vendor-profile";
import { isVendorSection } from "@/lib/vendor-profile-layout";

export default async function CustomerVendorSectionPage({ params, searchParams }: {
  params: Promise<{ vendorId: string; section: string }>;
  searchParams: Promise<VendorPageQuery>;
}) {
  const { vendorId, section } = await params;
  if (!isVendorSection(section) || section === "overview") notFound();
  return renderVendorProfile(vendorId, section, await searchParams);
}
