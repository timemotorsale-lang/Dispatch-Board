import type { SalesMediaItem } from "@/server/vehicle-360/sales-media-domain";
import { SALES_VIDEO_MAX_BYTES } from "@/server/vehicle-360/sales-media-domain";

type Format = "landscape" | "vertical";
export type MontageOptions = { title: string; script: string; format: Format; seconds: number; photos: SalesMediaItem[]; narration?: File; aiNarration?: boolean };

export function montageSources(photos: SalesMediaItem[], seconds: number) {
  // Keep each shot on screen for at least two seconds. The gallery itself is not limited.
  return photos.filter(photo => photo.href && photo.contentType.startsWith("image/")).slice(0, Math.floor(seconds / 2));
}

export function montageCaptions(script: string) {
  const captions = script.split("\n").map(line => line.trim()).filter(Boolean);
  if (captions.length > 6 || captions.some(line => line.length > 90)) throw new Error("Use up to six caption lines, 90 characters each.");
  return captions;
}

export function montageMime(hasAudio: boolean, supported: (type: string) => boolean) {
  const choices = hasAudio
    ? ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/mp4"]
    : ["video/webm;codecs=vp8", "video/webm;codecs=vp9", "video/mp4"];
  return choices.find(supported) ?? null;
}

function checkAbort(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException("Video creation cancelled.", "AbortError");
}

/** Fit the genuine photo in the frame without stretching or clipping any part of it. */
export function fitMontagePhoto(width: number, height: number, frameWidth: number, frameHeight: number) {
  const ratio = Math.min(frameWidth / width, frameHeight / height);
  return { width: width * ratio, height: height * ratio, x: (frameWidth - width * ratio) / 2, y: (frameHeight - height * ratio) / 2 };
}

function wrapText(context: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && context.measureText(line + " " + word).width > maxWidth) { lines.push(line); line = ""; }
    for (const char of (line ? " " : "") + word) {
      if (line && context.measureText(line + char).width > maxWidth) { lines.push(line); line = ""; }
      line += char;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const last = lines[maxLines - 1];
    let shortened = last;
    while (shortened && context.measureText(shortened + "…").width > maxWidth) shortened = shortened.slice(0, -1);
    lines[maxLines - 1] = shortened + "…";
  }
  return lines.slice(0, maxLines);
}

function canvasContext(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser cannot render a photo video.");
  return ctx;
}

export async function renderVehicleMontage(options: MontageOptions, signal: AbortSignal, progress: (message: string) => void): Promise<File> {
  checkAbort(signal);
  if (typeof MediaRecorder === "undefined" || typeof HTMLCanvasElement.prototype.captureStream !== "function" || typeof createImageBitmap !== "function") {
    throw new Error("Photo video creation is unavailable in this browser. Use a current Chrome or Edge browser, or upload a video.");
  }
  if (![30, 45, 60].includes(options.seconds)) throw new Error("Choose a 30-, 45- or 60-second video.");
  const sources = montageSources(options.photos, options.seconds);
  if (!sources.length) throw new Error("Upload at least one advertising photo first.");
  const captions = montageCaptions(options.script);
  const mimeType = montageMime(!!options.narration, type => MediaRecorder.isTypeSupported(type));
  if (!mimeType) throw new Error("This browser does not support an accepted video format. Upload a video instead.");
  if (options.narration && options.narration.size > 10 * 1024 * 1024) throw new Error("Narration files must be 10 MB or smaller.");
  if (document.visibilityState !== "visible") throw new Error("Keep this tab visible while creating a video.");

  const portrait = options.format === "vertical";
  const canvas = document.createElement("canvas");
  canvas.width = portrait ? 720 : 1280; canvas.height = portrait ? 1280 : 720;
  const context = canvasContext(canvas), { width, height } = canvas;
  const top = portrait ? 170 : 130, footer = (portrait ? 200 : 124) + (options.aiNarration ? 30 : 0), photoHeight = height - top - footer;
  const shots: HTMLCanvasElement[] = [];
  let recorder: MediaRecorder | undefined, stream: MediaStream | undefined, voice: AudioBufferSourceNode | undefined, audioContext: AudioContext | undefined;
  let destination: MediaStreamAudioDestinationNode | undefined;
  let hidden = false;
  let timer: number | undefined;
  const visibility = () => { if (document.visibilityState !== "visible") hidden = true; };
  document.addEventListener("visibilitychange", visibility);
  try {
    // Resume synchronously with the click before loading protected gallery images.
    if (options.narration) {
      audioContext = new AudioContext();
      await audioContext.resume();
      const audioBuffer = await audioContext.decodeAudioData(await options.narration.arrayBuffer());
      if (audioBuffer.duration > options.seconds) throw new Error("Narration is longer than the selected video duration. Choose a longer video or shorter narration.");
      destination = audioContext.createMediaStreamDestination();
      voice = audioContext.createBufferSource();
      voice.buffer = audioBuffer; voice.connect(destination);
    }
    for (const [index, source] of sources.entries()) {
      checkAbort(signal);
      if (hidden) throw new Error("Keep this tab visible while creating a video. Try again.");
      progress(`Loading photo ${index + 1} of ${sources.length}…`);
      const response = await fetch(source.href!, { signal, credentials: "same-origin" });
      if (!response.ok) throw new Error(`Could not open photo ${source.name}. Refresh the gallery and retry.`);
      const bitmap = await createImageBitmap(await response.blob());
      try {
        const shot = document.createElement("canvas");
        shot.width = width; shot.height = photoHeight;
        const ctx = canvasContext(shot); ctx.fillStyle = "#172437"; ctx.fillRect(0, 0, width, photoHeight);
        const rect = fitMontagePhoto(bitmap.width, bitmap.height, width, photoHeight);
        ctx.drawImage(bitmap, rect.x, rect.y, rect.width, rect.height);
        shots.push(shot);
      } finally { bitmap.close(); }
    }
    checkAbort(signal);

    function draw(index: number, captionIndex: number, transition = 1) {
      context.fillStyle = "#13243a"; context.fillRect(0, 0, width, height);
      context.fillStyle = "#ffffff"; context.textBaseline = "middle";
      context.font = `bold ${portrait ? 30 : 25}px Arial, sans-serif`;
      context.fillText("TIME MOTOR SALES", 32, 30);
      context.font = `bold ${portrait ? 35 : 32}px Arial, sans-serif`;
      wrapText(context, options.title || "Vehicle presentation", width - 64, 2).forEach((line, row) => context.fillText(line, 32, 67 + row * 34));
      if (index > 0 && transition < 1) {
        context.drawImage(shots[index - 1], 0, top);
        context.globalAlpha = transition;
      }
      context.drawImage(shots[index], 0, top);
      context.globalAlpha = 1;
      context.fillStyle = "#ffffff"; context.font = `${portrait ? 30 : 26}px Arial, sans-serif`;
      if (captions.length) wrapText(context, captions[captionIndex], width - 64, portrait ? 4 : 2).forEach((line, row) => context.fillText(line, 32, height - footer + 29 + row * 32));
      context.fillStyle = "#d5e4f4"; context.font = "20px Arial, sans-serif";
      if (options.aiNarration) context.fillText("AI-generated narration", 32, height - 47);
      context.fillText("Schedule a test drive", 32, height - 23);
      context.textAlign = "right"; context.fillText("timemotors.net", width - 32, height - 23); context.textAlign = "left";
    }

    draw(0, 0);
    stream = canvas.captureStream(24);
    if (destination) destination.stream.getAudioTracks().forEach(track => stream!.addTrack(track));
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 1_200_000, ...(destination ? { audioBitsPerSecond: 64_000 } : {}) });
    const capture = recorder;
    const chunks: Blob[] = [];
    let totalBytes = 0;
    const output = await new Promise<Blob>((resolve, reject) => {
      let settled = false, abortListener: () => void;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", abortListener);
        if (timer !== undefined) window.clearTimeout(timer);
        if (capture.state !== "inactive") capture.stop();
        if (error) reject(error);
        else resolve(new Blob(chunks, { type: capture.mimeType.startsWith("video/mp4") ? "video/mp4" : "video/webm" }));
      };
      abortListener = () => finish(new DOMException("Video creation cancelled.", "AbortError"));
      signal.addEventListener("abort", abortListener, { once: true });
      capture.ondataavailable = event => {
        if (!event.data.size || settled) return;
        totalBytes += event.data.size;
        if (totalBytes > SALES_VIDEO_MAX_BYTES) finish(new Error("The generated video is too large. Try a shorter duration."));
        else chunks.push(event.data);
      };
      capture.onerror = () => finish(new Error("The browser stopped recording. Try again or upload a video."));
      capture.onstop = () => finish();
      const started = performance.now();
      try {
        capture.start(1000); voice?.start();
      } catch (error) { finish(error instanceof Error ? error : new Error("Recording could not start.")); return; }
      let lastSecond = -1;
      function tick() {
        if (signal.aborted) { abortListener(); return; }
        if (hidden) { finish(new Error("Keep this tab visible while creating a video. Try again.")); return; }
        const elapsed = performance.now() - started;
        const fraction = Math.min(0.999999, elapsed / (options.seconds * 1000));
        try {
          const shot = fraction * shots.length;
          const index = Math.min(shots.length - 1, Math.floor(shot));
          const transition = Math.min(1, (shot - index) * options.seconds * 1000 / shots.length / 300);
          draw(index, Math.min(captions.length - 1, Math.floor(fraction * captions.length)), transition);
        }
        catch (error) { finish(error instanceof Error ? error : new Error("A video frame could not be rendered.")); return; }
        const seconds = Math.floor(elapsed / 1000);
        if (seconds !== lastSecond) { lastSecond = seconds; progress(`Rendering ${Math.min(options.seconds, seconds)} / ${options.seconds}s…`); }
        if (elapsed >= options.seconds * 1000) { if (capture.state !== "inactive") capture.stop(); timer = window.setTimeout(() => finish(new Error("The browser did not finish recording. Try again.")), 5000); return; }
        timer = window.setTimeout(tick, 40);
      }
      tick();
    });
    if (!output.size || output.size > SALES_VIDEO_MAX_BYTES) throw new Error("The rendered video is empty or exceeds the gallery file limit.");
    checkAbort(signal);
    const extension = output.type === "video/mp4" ? "mp4" : "webm";
    return new File([output], `TMS-photo-video-${Date.now()}.${extension}`, { type: output.type });
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", visibility);
    if (recorder && recorder.state !== "inactive") recorder.stop();
    if (voice) { try { voice.stop(); } catch { /* Not started, or already ended. */ } }
    stream?.getTracks().forEach(track => track.stop());
    destination?.stream.getTracks().forEach(track => track.stop());
    if (audioContext) await audioContext.close().catch(() => undefined);
    shots.forEach(shot => { shot.width = 0; shot.height = 0; });
    canvas.width = 0; canvas.height = 0;
  }
}
