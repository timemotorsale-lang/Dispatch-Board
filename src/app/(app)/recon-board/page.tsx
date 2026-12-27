import { renderReconPage } from "./render-recon-page";

export default async function TmsReconPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return renderReconPage(searchParams);
}
