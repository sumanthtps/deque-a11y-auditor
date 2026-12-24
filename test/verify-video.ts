// The video of a run: recorded when asked, kept or dropped as A11Y_VIDEO says, with captions and chapters
// that line up with the steps, and playable from the report (captions, chapters and the Watch buttons).
// --native records a run with the real screen reader, where no titles are drawn on the video.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, readFile, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { createAuditSession, runAudit } from "../src/audit.ts";
import type { NavStep, Run } from "../src/types.ts";

const native = process.argv.includes("--native");
const exists = (path: string) => access(path).then(() => true, () => false);
const label = native ? "native" : "browser";

async function audit(mode: string, fault: string | null, name: string, extra: Record<string, unknown> = {}) {
  process.env.A11Y_VIDEO = mode;
  const session = createAuditSession({ browserOnly: !native });
  try {
    const report = `results/video-${label}-${name}.json`;
    await rm(report.replace(".json", "-video.webm"), { force: true });
    return await runAudit({ "browser-only": !native, fault: fault ?? undefined, report, ...extra }, session);
  } finally {
    await session.close();
    delete process.env.A11Y_VIDEO;
  }
}

// A failing run with video on: the file, its tracks, and the report that plays it.
const failed = await audit("all", "focus", "all");
const { video } = failed.report;
assert.ok(video, `the run should have a video: ${failed.report.errors.join(" ")}`);
const file = resolve(dirname(failed.reportPath), video.file);
const bytes = await readFile(file);
assert.equal(bytes.subarray(0, 4).toString("hex"), "1a45dfa3", "the video is a WebM file");
assert.ok(bytes.length > 5000, `the video has frames (${bytes.length} bytes)`);
const timed = failed.report.navigation.filter((step: NavStep) => Number.isFinite(step.videoAt));
assert.equal(timed.length, failed.report.navigation.length, "every step is marked in the video");
assert.ok(timed.every((step: NavStep, index: number) => index === 0 || step.videoAt! >= timed[index - 1].videoAt!), "steps are in time order");
assert.equal(video.chapters.length, timed.length);
assert.ok(video.lengthMs >= timed.at(-1)!.videoAt!, "the video runs past the last step");
if (native) assert.ok(video.captions.some((cue) => cue.text.startsWith("Heard:")), "captions carry what the reader said");
for (const track of [video.captionsFile, video.chaptersFile]) {
  assert.match(await readFile(resolve(dirname(failed.reportPath), track), "utf8"), /^WEBVTT\n\n1\n\d\d:\d\d:\d\d\.\d{3} --> /);
}
const html = failed.reportPath.replace(/\.json$/, ".html");
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const blocked: string[] = [];
  page.on("console", (message) => { if (/Content.Security.Policy/i.test(message.text())) blocked.push(message.text()); });
  await page.goto(pathToFileURL(resolve(html)).href);
  const player = page.locator("video");
  await player.evaluate((element: HTMLVideoElement) => element.readyState >= 1 || new Promise((done, fail) => {
    element.addEventListener("loadedmetadata", done, { once: true });
    element.addEventListener("error", () => fail(new Error(`video error ${element.error?.code}`)), { once: true });
    setTimeout(() => fail(new Error("the video did not load")), 10000);
  }));
  const tracks = await player.evaluate(async (element: HTMLVideoElement) => {
    for (const track of element.textTracks) track.mode = "hidden";
    await new Promise((done) => setTimeout(done, 800));
    return [...element.textTracks].map((track) => ({ kind: track.kind, cues: track.cues?.length ?? 0 }));
  });
  assert.deepEqual(tracks.map(({ kind }) => kind), ["captions", "chapters"]);
  assert.ok(tracks.every(({ cues }) => cues > 0), `both tracks load their cues: ${JSON.stringify(tracks)}`);
  const watch = page.locator(".seek").nth(1);
  const at = Number(await watch.getAttribute("data-at"));
  await watch.click();
  assert.ok(Math.abs(await player.evaluate((element: HTMLVideoElement) => element.currentTime) - at) < 0.6, "a Watch button moves the video to its step");
  assert.ok(await player.evaluate((element: HTMLVideoElement) => element === document.activeElement), "and puts focus on the video");
  assert.deepEqual(blocked, [], "the report's security policy lets the video and captions load");
} finally {
  await browser.close();
}

// The keep-or-drop rules don't depend on the reader, so they run once, without one.
if (!native) {
// With failures only, a run that passes keeps no video; with video off, nothing is recorded.
const passed = await audit("failures", null, "failures");
assert.equal(passed.report.video, undefined);
assert.equal(await exists(passed.reportPath.replace(".json", "-video.webm")), false, "a passing run's video is deleted");
const off = await audit("off", "focus", "off");
assert.equal(off.report.video, undefined);
assert.equal(await exists(off.reportPath.replace(".json", "-video.webm")), false);
// Private evidence: no video, and the report says why.
const restricted = await audit("all", "focus", "private", { "private-evidence": true });
assert.equal(restricted.report.video, undefined);
assert.ok(restricted.report.review?.some(({ id }) => id === "video-off"));


  // A page scan has chapters for its phases, and its findings as captions.
  const child = spawnSync(process.execPath, ["src/discover.ts", "--fixture-fault", "--report", "results/video-discovery.json"], { stdio: "inherit", env: { ...process.env, A11Y_VIDEO: "all", A11Y_VIDEO_SIZE: "small" } });
  assert.equal(child.status, 1, "the seeded fault fails the scan");
  const [scan] = JSON.parse(await readFile("results/video-discovery.json", "utf8")) as Run[];
  assert.ok(scan.video, `the scan has a video: ${scan.errors?.join(" ")}`);
  assert.equal(scan.video.byStep, false);
  assert.ok(scan.video.chapters.some((cue) => cue.text === "Tabbing through the page"));
  assert.ok(scan.video.captions.some((cue) => /^(Failed|Found): /.test(cue.text)), "findings show as captions");
  assert.deepEqual(scan.video.size, { width: 640, height: 360 });
}
console.log(`Verified run videos (${label}): recorded, captioned, chaptered, playable from the report, and dropped when not wanted.`);
