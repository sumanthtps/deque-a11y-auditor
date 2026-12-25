// A video of each run, so it can be watched again: what the page showed, with what the screen reader
// said as captions and a chapter for each step. Configured by environment variables (or repo variables
// in CI), because videos are large:
//
//   A11Y_VIDEO          all (default), failures (keep only runs that did not pass), or off. Every window of a
//                       run is recorded: the page scan, the window that presses controls, and the screen
//                       reader's read-through, and the report plays them one after another.
//   A11Y_VIDEO_SIZE     small (640x360), medium (960x540, default), large (1280x720), or WIDTHxHEIGHT
//   A11Y_VIDEO_FPS      frames a second, 1 to 30 (default 10)
//   A11Y_VIDEO_QUALITY  JPEG quality of each frame, 10 to 100 (default 70)
//   A11Y_VIDEO_OVERLAYS on, off, or auto (default): step titles drawn on the video. Auto turns them off
//                       with a real screen reader, so that the reader never hears them.
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, relative, sep } from "node:path";
import type { Page } from "playwright";
import type { Check, NavStep, Run, Step, VideoClip } from "./types.ts";
import { messageOf } from "./files.ts";

export type VideoSettings = ReturnType<typeof videoSettings>;
export type VideoRecorder = NonNullable<Awaited<ReturnType<typeof startVideo>>>;

// A timed line of text: a caption or a chapter.
export interface Cue {
  start: number;
  end: number;
  text: string;
}

// One phase of a page scan (loading, the Tab walk, presses), with its time into the video.
export interface VideoPhase {
  at: number;
  name: string;
}

const sizes: Record<string, { width: number; height: number }> = { small: { width: 640, height: 360 }, medium: { width: 960, height: 540 }, large: { width: 1280, height: 720 } };
const modes = ["off", "failures", "all"];

export function videoSettings(env: NodeJS.ProcessEnv = process.env, flags: { video?: string; "video-size"?: string } = {}) {
  const mode = String(flags.video ?? (env.A11Y_VIDEO || "all")).toLowerCase();
  if (!modes.includes(mode)) throw new Error(`A11Y_VIDEO must be ${modes.join(", ")}; got "${mode}".`);
  const sizeName = String(flags["video-size"] ?? env.A11Y_VIDEO_SIZE ?? "medium").toLowerCase();
  const custom = /^(\d{3,4})x(\d{3,4})$/.exec(sizeName);
  const size = sizes[sizeName] ?? (custom && { width: Number(custom[1]), height: Number(custom[2]) });
  if (!size || size.width > 1920 || size.height > 1080) throw new Error(`A11Y_VIDEO_SIZE must be small, medium, large, or WIDTHxHEIGHT up to 1920x1080; got "${sizeName}".`);
  const number = (value: string | undefined, low: number, high: number, fallback: number, name: string) => {
    if (value === undefined || value === "") return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < low || parsed > high) throw new Error(`${name} must be a whole number from ${low} to ${high}; got "${value}".`);
    return parsed;
  };
  const overlays = String(env.A11Y_VIDEO_OVERLAYS ?? "auto").toLowerCase();
  if (!["on", "off", "auto"].includes(overlays)) throw new Error(`A11Y_VIDEO_OVERLAYS must be on, off, or auto; got "${overlays}".`);
  return {
    mode, size,
    fps: number(env.A11Y_VIDEO_FPS, 1, 30, 10, "A11Y_VIDEO_FPS"),
    quality: number(env.A11Y_VIDEO_QUALITY, 10, 100, 70, "A11Y_VIDEO_QUALITY"),
    overlays,
  };
}

export const clock = (ms: number) => {
  const total = Math.max(0, ms);
  const hours = Math.floor(total / 3600000);
  const minutes = Math.floor(total / 60000) % 60;
  const seconds = Math.floor(total / 1000) % 60;
  const millis = Math.floor(total % 1000);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
};
export const shortClock = (ms: number) => {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

// WebVTT text: a cue can't hold a blank line or the "-->" arrow, and &, < and > are markup.
const cueText = (text: string) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/--&gt;/g, "→").replace(/\r?\n\s*\r?\n/g, "\n").trim() || " ";

export function webVtt(cues: Cue[]) {
  return `WEBVTT\n\n${cues.filter((cue) => cue.end > cue.start).map((cue, index: number) => `${index + 1}\n${clock(cue.start)} --> ${clock(cue.end)}\n${cueText(cue.text)}\n`).join("\n")}`;
}

// Captions and chapters from the steps of a run: each step from its start to the next one's start.
export function videoTracks(steps: NavStep[], checks: Check[], { length, phases = [] }: { length?: number; phases?: VideoPhase[] } = {}) {
  const timed = steps.filter((step): step is NavStep & { videoAt: number } => Number.isFinite(step.videoAt)).sort((a, b) => a.videoAt - b.videoAt);
  const end = (index: number) => Math.max(timed[index].videoAt + 500, timed[index + 1]?.videoAt ?? length ?? (timed[index].videoAt + (timed[index].durationMs ?? 2000) + 1500));
  const at = (number: number) => checks.filter((check: Check) => check.step === number);
  const captions = timed.map((step, index: number): Cue => {
    const heard = [...new Set(at(step.number).flatMap((check: Check) => check.announcements ?? []).filter(Boolean))];
    const found = at(step.number).find((check: Check) => check.summary || check.help);
    const text = heard.length ? `Heard: ${heard.join(" / ")}`
      : found ? `${found.result === "fail" ? "Failed" : "Found"}: ${found.summary ?? found.help}`
      : step.result === "observed" ? `${step.key} to ${step.after ?? "the next control"}` : `Step ${step.number}, ${step.key}: nothing was heard`;
    return { start: step.videoAt, end: end(index), text: text.slice(0, 400) };
  });
  // Chapters are the scan's phases when it has them, or else one for each step.
  const sorted = phases.filter((phase) => Number.isFinite(phase.at)).sort((a, b) => a.at - b.at);
  const chapters = sorted.length
    ? sorted.map((phase, index) => ({ start: phase.at, end: Math.max(phase.at + 500, sorted[index + 1]?.at ?? length ?? phase.at + 2000), text: phase.name }))
    : timed.map((step, index: number): Cue => ({ start: step.videoAt, end: end(index), text: `Step ${step.number}: ${step.key}${step.result && !["pass", "observed"].includes(step.result) ? ` (${step.result.replaceAll("-", " ")})` : ""}` }));
  return { captions, chapters };
}

// Records one page. `now()` is the time into the video, for marking steps. Overlays are hidden while
// screenshots are taken, so that they never show in the evidence or the focus map.
export async function startVideo(page: Page, settings: VideoSettings | null, { file, redact = false, realReader = false, log = () => {} }: { file: string; redact?: boolean; realReader?: boolean; log?: (message: string) => void }) {
  if (!settings || settings.mode === "off") return null;
  const overlays = settings.overlays === "on" || (settings.overlays === "auto" && !realReader);
  try {
    await mkdir(dirname(file), { recursive: true });
    await page.screencast.start({ path: file, size: settings.size, fps: settings.fps, quality: settings.quality });
  } catch (error) {
    log(`Video: recording could not start: ${messageOf(error)}`);
    return null;
  }
  const started = Date.now();
  // With screenshots pixelated, the video is blurred too: one overlay with no text, so nothing is read out.
  if (redact) await page.screencast.showOverlay('<div aria-hidden="true" style="position:fixed;inset:0;backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);pointer-events:none"></div>').catch((error) => log(`Video: blur failed: ${error.message}`));
  let stopped = false;
  let length = 0;
  return {
    file, redacted: redact, overlays,
    now: () => Date.now() - started,
    phases: [] as VideoPhase[],
    phase(name: string) { this.phases.push({ at: Date.now() - started, name }); },
    async chapter(title: string, description?: string) {
      if (overlays) await page.screencast.showChapter(title, { description, duration: 900 }).catch(() => {});
    },
    async hidden<T>(work: () => Promise<T>): Promise<T> {
      await page.screencast.hideOverlays().catch(() => {});
      try {
        return await work();
      } finally {
        await page.screencast.showOverlays().catch(() => {});
      }
    },
    async stop() {
      if (stopped) return length;
      stopped = true;
      length = Date.now() - started;
      await page.screencast.stop().catch((error) => log(`Video: saving failed: ${error.message}`));
      return length;
    },
  };
}

// Saves the video's details on the report, or deletes it when only failed runs keep their video.
export async function finishVideo(recorder: VideoRecorder | null, report: Run, reportPath: string, settings: VideoSettings) {
  if (!recorder) return;
  const length = await recorder.stop();
  if (recorder.phases.length) report.videoPhases = recorder.phases;
  const keep = settings.mode === "all" || !["pass", "browser-only", "scan-complete"].includes(report.result ?? "");
  const size = await stat(recorder.file).then((info) => info.size).catch(() => 0);
  if (!keep || !size) {
    await rm(recorder.file, { force: true });
    if (!size && keep) report.errors.push("Video: no video was saved.");
    return;
  }
  const { captions, chapters } = videoTracks(report.navigation, report.checks, { length, phases: report.videoPhases });
  delete report.videoPhases;
  // The same captions and chapters as files beside the video, for any video player.
  const base = recorder.file.replace(/\.webm$/i, "");
  await writeFile(`${base}.captions.vtt`, webVtt(captions));
  await writeFile(`${base}.chapters.vtt`, webVtt(chapters));
  const near = (path: string) => relative(dirname(reportPath), path).split(sep).join("/");
  report.video = {
    file: near(recorder.file), captionsFile: near(`${base}.captions.vtt`), chaptersFile: near(`${base}.chapters.vtt`),
    lengthMs: length, bytes: size, size: settings.size, fps: settings.fps, blurred: recorder.redacted,
    captions, chapters, byStep: !recorder.phases.length,
  };
}

// Records one more window of a run: the press window or the screen reader's. The scan's own video has captions
// from its steps; these have chapters from their phases. Returns null when video is off.
export async function startClip(page: Page, settings: VideoSettings | null, { file, realReader = false, log = () => {} }: { file: string; realReader?: boolean; log?: (message: string) => void }) {
  return startVideo(page, settings ? { ...settings, overlays: "off" } : settings, { file, realReader, log });
}

// Saves a clip on the run, or deletes it when only failed runs keep their videos. Call it before the window
// closes, because a recording stops with its page.
export async function finishClip(recorder: VideoRecorder | null, run: Run, reportPath: string, settings: VideoSettings | null, { kind, label }: { kind: VideoClip["kind"]; label: string }) {
  if (!recorder || !settings) return;
  const length = await recorder.stop();
  const keep = settings.mode === "all" || !["pass", "browser-only", "scan-complete"].includes(run.result ?? "");
  const size = await stat(recorder.file).then((info) => info.size).catch(() => 0);
  if (!keep || !size) {
    await rm(recorder.file, { force: true });
    return;
  }
  const phases = [...recorder.phases].sort((a, b) => a.at - b.at);
  const chapters = phases.map((phase, index) => ({ start: phase.at, end: Math.max(phase.at + 500, phases[index + 1]?.at ?? length), text: phase.name }));
  const base = recorder.file.replace(/\.webm$/i, "");
  if (chapters.length) await writeFile(`${base}.chapters.vtt`, webVtt(chapters));
  const near = relative(dirname(reportPath), recorder.file).split(sep).join("/");
  (run.clips ??= []).push({ kind, label, file: near, lengthMs: length, bytes: size, chapters });
}
