import assert from "node:assert/strict";
import { test } from "node:test";
import { clock, videoSettings, videoTracks, webVtt } from "../src/video.ts";
import { asCheck } from "./helpers.ts";

test("video settings come from the environment, with safe defaults and clear errors", () => {
  assert.deepEqual(videoSettings({}), { mode: "all", size: { width: 960, height: 540 }, fps: 10, quality: 70, overlays: "auto" });
  const set = videoSettings({ A11Y_VIDEO: "Failures", A11Y_VIDEO_SIZE: "1280x720", A11Y_VIDEO_FPS: "5", A11Y_VIDEO_QUALITY: "40", A11Y_VIDEO_OVERLAYS: "off" });
  assert.deepEqual(set, { mode: "failures", size: { width: 1280, height: 720 }, fps: 5, quality: 40, overlays: "off" });
  assert.equal(videoSettings({ A11Y_VIDEO: "off" }, { video: "all" }).mode, "all", "the command line wins");
  assert.equal(videoSettings({ A11Y_VIDEO: "off" }).mode, "off", "A11Y_VIDEO=off turns every video off");
  assert.equal(videoSettings({ A11Y_VIDEO: "" }).mode, "all", "an empty value in .env keeps the default");
  assert.throws(() => videoSettings({ A11Y_VIDEO: "yes" }), /off, failures, all/);
  assert.throws(() => videoSettings({ A11Y_VIDEO_SIZE: "4000x3000" }), /1920x1080/);
  assert.throws(() => videoSettings({ A11Y_VIDEO_FPS: "60" }), /1 to 30/);
});

test("captions carry what was heard at each step, and chapters name each step", () => {
  const steps = [
    { number: 1, key: "Tab", videoAt: 1000, durationMs: 800, result: "pass" },
    { number: 2, key: "Enter", videoAt: 3500, durationMs: 900, result: "fail" },
    { number: 3, key: "Escape" },
  ];
  const checks = [
    { step: 1, announcements: ["Search, edit text"] },
    { step: 1, announcements: ["Search, edit text"] },
    { step: 2, announcements: [] },
  ].map(asCheck);
  const { captions, chapters } = videoTracks(steps, checks, { length: 6000 });
  assert.deepEqual(captions.map(({ start, end }) => [start, end]), [[1000, 3500], [3500, 6000]]);
  assert.equal(captions[0].text, "Heard: Search, edit text");
  assert.match(captions[1].text, /nothing was heard/);
  assert.equal(chapters[1].text, "Step 2: Enter (fail)");
  const vtt = webVtt([{ start: 0, end: 1500, text: "a --> b\n\nc" }, { start: 5, end: 5, text: "empty" }]);
  assert.match(vtt, /^WEBVTT\n\n1\n00:00:00\.000 --> 00:00:01\.500\na → b\nc\n$/);
  assert.equal(clock(3723004), "01:02:03.004");
  assert.match(webVtt([{ start: 0, end: 1000, text: "<b> & a < b" }]), /\n&lt;b&gt; &amp; a &lt; b\n$/, "markup characters are escaped");
});
