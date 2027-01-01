export const salesShotGroups = [
  { label: "Exterior", shots: ["Front three-quarter", "Front", "Driver side", "Rear three-quarter", "Rear", "Passenger side", "Passenger front three-quarter", "Passenger rear three-quarter", "Roof", "Hood"] },
  { label: "Interior", shots: ["Driver seat", "Passenger seat", "Rear seats", "Dashboard", "Steering wheel", "Odometer", "Infotainment", "Climate controls", "Center console", "Door panels", "Headliner", "Cargo area", "Third row"] },
  { label: "Features & condition", shots: ["Engine bay", "Front wheel", "Rear wheel", "Tire tread", "Headlights", "Tail lights", "Mirrors", "Charging port", "Key features", "Visible wear", "Other condition"] },
].map(group => ({ label: group.label, shots: group.shots.map(label => ({ label, code: label.toLowerCase().replace(/[^a-z0-9]+/g, "-") })) }));

export function salesShotCode(name: string) {
  const match = /^sales-shot-([a-z0-9-]+)__/.exec(name);
  return match && salesShotGroups.some(group => group.shots.some(shot => shot.code === match[1])) ? match[1] : null;
}
export function salesShotName(code: string, name: string) {
  if (!salesShotGroups.some(group => group.shots.some(shot => shot.code === code))) return name;
  return `sales-shot-${code}__${name}`.slice(0, 240);
}
export type SalesPhotoEdit = { rotation: number; crop: string; brightness: number; caption: string };

export async function editSalesPhoto(href: string, originalName: string, edit: SalesPhotoEdit): Promise<File> {
  const response = await fetch(href);
  if (!response.ok) throw new Error("Could not load the original photo.");
  const image = await createImageBitmap(await response.blob());
  try {
    const angle = ((edit.rotation % 360) + 360) % 360;
    if (![0, 90, 180, 270].includes(angle)) throw new Error("Invalid rotation.");
    const swap = angle === 90 || angle === 270;
    const width = swap ? image.height : image.width, height = swap ? image.width : image.height;
    const ratio = ({ "4:3": 4 / 3, "1:1": 1, "16:9": 16 / 9 } as Record<string, number>)[edit.crop] ?? width / height;
    const cropWidth = Math.min(width, height * ratio), cropHeight = Math.min(height, width / ratio);
    const scale = Math.min(1, 2048 / Math.max(cropWidth, cropHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(cropWidth * scale)); canvas.height = Math.max(1, Math.round(cropHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Image editing is not supported on this device.");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.scale(scale, scale); ctx.rotate(angle * Math.PI / 180);
    ctx.filter = `brightness(${Math.min(120, Math.max(80, edit.brightness))}%)`;
    ctx.drawImage(image, -image.width / 2, -image.height / 2);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("Could not prepare edited photo.")), "image/jpeg", 0.9));
    const label = edit.caption.trim().replace(/[^a-zA-Z0-9 _-]/g, "").slice(0, 60);
    const name = originalName.replace(/\.[^.]+$/, "").slice(0, 140);
    return new File([blob], `${label || name}-edited.jpg`, { type: "image/jpeg" });
  } finally { image.close(); }
}
