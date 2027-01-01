import { inferVehiclePhotoAngle } from "@/lib/vehicle-photo-coverage";
import type { SalesMediaItem } from "@/server/vehicle-360/sales-media-domain";

type Facts = { year?: number | null; make?: string | null; model?: string | null; color?: string | null; mileage?: number | null; mileageUnit?: string | null };
function fact(value: unknown) {
  return typeof value === "string" && /^[\p{L}\p{N} .&'-]{1,35}$/u.test(value.trim()) && !/^(unknown|pending|not recorded|n\/a)$/i.test(value.trim()) ? value.trim() : "";
}
export function videoDrafts(vehicle: Facts) {
  const title = [Number.isInteger(vehicle.year) && vehicle.year! >= 1886 && vehicle.year! <= 2100 ? vehicle.year : "", fact(vehicle.make), fact(vehicle.model)].filter(Boolean).join(" ");
  const color = fact(vehicle.color);
  const detail = color ? ["Exterior color: " + color + "."] : [];
  if (typeof vehicle.mileage === "number" && Number.isSafeInteger(vehicle.mileage) && vehicle.mileage >= 0 && ["MILES", "KILOMETERS"].includes(vehicle.mileageUnit ?? "")) detail.push("Recorded odometer: " + vehicle.mileage.toLocaleString("en-US") + (vehicle.mileageUnit === "MILES" ? " miles." : " kilometers."));
  const identity = title ? "Explore this " + title + "." : "Explore this vehicle.";
  return [
    [identity, ...detail, "Contact Time Motor Sales for details."],
    ["Take a closer look" + (title ? " at this " + title : "") + ".", ...detail, "Ask Time Motor Sales about this vehicle."],
    [title ? title + " at Time Motor Sales." : "A closer look at this vehicle.", ...detail, "Contact us to learn more."],
  ].map(lines => lines.filter(line => line.length <= 90).join("\n"));
}
export function videoDraftSelection(photos: SalesMediaItem[], seconds: number) {
  const available = photos.filter(photo => photo.href && photo.contentType.startsWith("image/"));
  const seen = new Set<string>(), primary: SalesMediaItem[] = [], remainder: SalesMediaItem[] = [];
  for (const photo of available) {
    const angle = inferVehiclePhotoAngle(photo.name);
    // Preserve the cover; diversify known views. Untagged batch captures retain order.
    if (!primary.length || !angle || !seen.has(angle)) primary.push(photo);
    else remainder.push(photo);
    if (angle) seen.add(angle);
  }
  return [...primary, ...remainder].slice(0, Math.floor(seconds / 2));
}
export function approvedVideoScript(drafts: string[], script: unknown): script is string {
  return typeof script === "string" && drafts.includes(script);
}
