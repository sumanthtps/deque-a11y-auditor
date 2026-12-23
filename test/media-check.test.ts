import assert from "node:assert/strict";
import { test } from "node:test";
import { captionProblem, parseCaptions } from "../src/media-check.ts";

const vtt = "WEBVTT\n\n00:00.000 --> 00:04.000\nHello\n\n00:05.000 --> 00:40.000\nWelcome to the course.\n";

test("cue times are read from WebVTT and SRT", () => {
  assert.deepEqual(parseCaptions(vtt), [{ start: 0, end: 4 }, { start: 5, end: 40 }]);
  assert.deepEqual(parseCaptions("1\n00:00:01,000 --> 00:00:02,500\nHi\n\n2\n01:00:00,000 --> 01:00:03,000\nBye"), [{ start: 1, end: 2.5 }, { start: 3600, end: 3603 }]);
  assert.deepEqual(parseCaptions("WEBVTT\n\nNOTE nothing here"), []);
});

test("a missing, empty, or short captions file is reported", () => {
  assert.equal(captionProblem({ status: 404, cues: [] }), "could not be loaded (HTTP 404)");
  assert.equal(captionProblem({ status: 200, cues: [] }), "has no captions in it");
  assert.equal(captionProblem({ status: 200, cues: parseCaptions(vtt), duration: 120 }), "ends at 0:40, but the video runs 2:00");
  const sparse = [{ start: 0, end: 5 }, { start: 100, end: 105 }];
  assert.equal(captionProblem({ status: 200, cues: sparse, duration: 110 }), "shows captions for only 9% of the 1:50 video");
});

test("captions that cover the video, or a video of unknown length, pass", () => {
  assert.equal(captionProblem({ status: 200, cues: parseCaptions(vtt), duration: 45 }), null);
  assert.equal(captionProblem({ status: 200, cues: parseCaptions(vtt), duration: null }), null);
  // Overlapping cues are counted once.
  assert.equal(captionProblem({ status: 200, cues: [{ start: 0, end: 30 }, { start: 10, end: 30 }, { start: 29, end: 31 }], duration: 40 }), null);
});
