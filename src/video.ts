// A video of each run, so it can be watched again: what the page showed, with what the screen reader
// said as captions and a chapter for each step. Configured by environment variables (or repo variables
// in CI), because videos are large:
//
//   A11Y_VIDEO          off (default), failures (keep only runs that did not pass), or all
//   A11Y_VIDEO_SIZE     small (640x360), medium (960x540, default), large (1280x720), or WIDTHxHEIGHT
//   A11Y_VIDEO_FPS      frames a second, 1 to 30 (default 10)
//   A11Y_VIDEO_QUALITY  JPEG quality of each frame, 10 to 100 (default 70)
//   A11Y_VIDEO_OVERLAYS on, off, or auto (default): step titles drawn on the video. Auto turns them off
//                       with a real screen reader, so that the reader never hears them.
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, relative, sep } from "node:path";
import type { Page } from "playwright";
import type { Check, NavStep, Run, Step } from "./types.ts";
import { messageOf } from "./files.ts";

const sizes = { small: { width: 640, height: 360 }, medium: { width: 960, height: 540 }, large: { width: 1280, height: 720 } };
const modes = ["off", "failures", "all"];

export function videoSettings(env = process.env, flags = {}) {
  const mode = String(flags.video ?? env.A11Y_VIDEO ?? "off").toLowerCase();
  if (!modes.includes(mode)) throw new Error(`A11Y_VIDEO must be ${modes.join(", ")}; got "${mode}".`);
  const sizeName = String(flags["video-size"] ?? env.A11Y_VIDEO_SIZE ?? "medium").toLowerCase();
  const custom = /^(\d{3,4})x(\d{3,4})$/.exec(sizeName);
  const size = sizes[sizeName] ?? (custom && { width: Number(custom[1]), height: Number(custom[2]) });
  if (!size || size.width > 1920 || size.height > 1080) throw new Error(`A11Y_VIDEO_SIZE must be small, medium, large, or WIDTHxHEIGHT up to 1920x1080; got "${sizeName}".`);
  const number = (value, low, high, fallback, name) => {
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

export function webVtt(cues) {
  return `WEBVTT\n\n${cues.filter((cue) => cue.end > cue.start).map((cue, index: number) => `${index + 1}\n${clock(cue.start)} --> ${clock(cue.end)}\n${cueText(cue.text)}\n`).join("\n")}`;
}

// Captions and chapters from the steps of a run: each step from its start to the next one's start.
export function videoTracks(steps: NavStep[], checks: Check[], { length, phases = [] } = {}) {
  const timed = steps.filter((step: NavStep) => Number.isFinite(step.videoAt)).sort((a, b) => a.videoAt - b.videoAt);
  const end = (index: number) => Math.max(timed[index].videoAt + 500, timed[index + 1]?.videoAt ?? length ?? (timed[index].videoAt + (timed[index].durationMs ?? 2000) + 1500));
  const at = (number) => checks.filter((check: Check) => check.step === number);
  const captions = timed.map((step: NavStep, index: number) => {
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
    : timed.map((step: NavStep, index: number) => ({ start: step.videoAt, end: end(index), text: `Step ${step.number}: ${step.key}${step.result && !["pass", "observed"].includes(step.result) ? ` (${step.result.replaceAll("-", " ")})` : ""}` }));
  return { captions, chapters };
}

// Records one page. `now()` is the time into the video, for marking steps. Overlays are hidden while
// screenshots are taken, so that they never show in the evidence or the focus map.
export async function startVideo(page: Page, settings, { file, redact = false, realReader = false, log = () => {} } = {}) {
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
    phases: [],
    phase(name) { this.phases.push({ at: Date.now() - started, name }); },
    async chapter(title: string, description) {
      if (overlays) await page.screencast.showChapter(title, { description, duration: 900 }).catch(() => {});
    },
    async hidden(work) {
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
export async function finishVideo(recorder, report: Run, reportPath, settings) {
  if (!recorder) return;
  const length = await recorder.stop();
  if (recorder.phases.length) report.videoPhases = recorder.phases;
  const keep = settings.mode === "all" || !["pass", "browser-only", "scan-complete"].includes(report.result);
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
  const near = (path) => relative(dirname(reportPath), path).split(sep).join("/");
  report.video = {
    file: near(recorder.file), captionsFile: near(`${base}.captions.vtt`), chaptersFile: near(`${base}.chapters.vtt`),
    lengthMs: length, bytes: size, size: settings.size, fps: settings.fps, blurred: recorder.redacted,
    captions, chapters, byStep: !recorder.phases.length,
  };
}
