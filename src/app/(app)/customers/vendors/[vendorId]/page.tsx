import { renderVendorProfile, type VendorPageQuery } from "@/features/vendors/render-vendor-profile";

export default async function CustomerVendorProfilePage({ params, searchParams }: {
  params: Promise<{ vendorId: string }>;
  searchParams: Promise<VendorPageQuery>;
}) {
  const { vendorId } = await params;
  return renderVendorProfile(vendorId, "overview", await searchParams);
}
