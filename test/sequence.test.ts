import assert from "node:assert/strict";
import { test } from "node:test";
import { sequenceChecks, sequenceFindings } from "../src/sequence.ts";
import { badge, downscale, drawFocusMap, viewAround } from "../src/focus-map.ts";
import type { NavStep, StepContext } from "../src/types.ts";
import { asRun } from "./helpers.ts";

const at = (left: number, top: number, extra: Partial<StepContext> & { name?: string; label?: string } = {}) => ({
  url: "https://example.test/", focused: true, tag: "button", accessibleName: extra.name ?? `B${left}-${top}`, visibleLabel: extra.label ?? extra.name ?? `B${left}-${top}`,
  box: { left, top, right: left + 80, bottom: top + 30 }, pinned: false, rtl: false, hidden: false, dialog: null, modalOpen: false, insideModal: false,
  group: null, list: null, column: null, ...extra,
});

test("a Tab that moves back up the page is flagged, and the same move by Shift+Tab is not", () => {
  const forward = sequenceFindings([
    { number: 1, key: "Tab", context: at(0, 0) },
    { number: 2, key: "Tab", context: at(0, 100) },
    { number: 3, key: "Tab", context: at(0, 50) },
  ]);
  assert.deepEqual(forward.map(({ kind, step }) => [kind, step]), [["direction", 3]]);
  const backward = sequenceFindings([
    { number: 1, key: "Tab", context: at(0, 100) },
    { number: 2, key: "Shift+Tab", context: at(0, 50) },
    { number: 3, key: "Shift+Tab", context: at(0, 0) },
  ]);
  assert.deepEqual(backward, []);
  const wrongBack = sequenceFindings([
    { number: 1, key: "Tab", context: at(0, 50) },
    { number: 2, key: "Shift+Tab", context: at(0, 100) },
  ]);
  assert.deepEqual(wrongBack.map(({ kind, step }) => [kind, step]), [["direction", 2]]);
});

test("another key between Tab presses ends the run, so a Back to top link is not a jump", () => {
  assert.deepEqual(sequenceFindings([
    { number: 1, key: "Tab", context: at(0, 0) },
    { number: 2, key: "Tab", context: at(0, 900, { name: "Back to top" }) },
    { number: 3, key: "Enter", context: at(0, 900, { name: "Back to top" }) },
    { number: 4, key: "Tab", context: at(0, 40) },
  ]).map(({ kind }) => kind), []);
});

test("moving to the top of the next column is not a jump, and a new page starts a new run", () => {
  assert.deepEqual(sequenceFindings([
    { number: 1, key: "Tab", context: at(0, 300) },
    { number: 2, key: "Tab", context: at(400, 0) },
    { number: 3, key: "Tab", context: { ...at(0, 0), url: "https://example.test/next" } },
  ]), []);
});

test("label in name, hidden focus, and focus leaving an open dialog are flagged", () => {
  const findings = sequenceFindings([
    { number: 1, key: "Tab", context: at(0, 0, { label: "Shortlisted only", name: "Miscellaneous option" }) },
    { number: 2, key: "Tab", context: at(0, 50, { hidden: true }) },
    { number: 3, key: "Enter", context: at(0, 80, { modalOpen: true, insideModal: true, dialog: { name: "Filters" } }) },
    { number: 4, key: "Tab", context: at(0, 120, { modalOpen: true, insideModal: false }) },
  ]);
  assert.deepEqual(findings.map(({ kind }) => kind), ["label-in-name", "hidden-focus", "left-dialog"]);
  assert.match(findings[0].summary, /Shortlisted only/);
});

test("entering a group, dialog, list, or column checks that its name was heard", () => {
  const findings = sequenceFindings([
    { number: 1, key: "Tab", context: at(0, 0), heard: ["Start, button"] },
    { number: 2, key: "Tab", context: at(0, 40, { group: { name: "Delivery" } }), heard: ["Express, radio button"] },
    { number: 3, key: "Tab", context: at(0, 80, { group: { name: "Payment" } }), heard: ["Payment, group, Card, radio button"] },
    { number: 4, key: "Tab", context: at(0, 120, { list: { position: 1, count: 4 } }), heard: ["link, Home"] },
    { number: 5, key: "Tab", context: at(0, 160, { column: "Status" }), heard: ["Open"] },
  ]);
  assert.deepEqual(findings.map(({ kind, step }) => [kind, step]), [["group-not-announced", 2], ["list-not-announced", 4], ["column-not-announced", 5]]);
  const [check] = sequenceChecks(findings);
  assert.equal(check.result, "needs-review", "sequence findings never fail a run");
  assert.equal(check.checkpoint, "1.3.1.d");
  assert.ok(check.rule!.url!.startsWith("https://www.w3.org/WAI/WCAG22/Understanding/"));
});

test("the focus map numbers each step, and views stay inside the image", () => {
  const image = { width: 400, height: 300, pixels: Buffer.alloc(400 * 300 * 3, 255) };
  drawFocusMap(image, [{ number: 1, box: { left: 40, top: 60, right: 120, bottom: 90 } }, { number: 12, box: { left: 200, top: 200, right: 300, bottom: 230 }, jump: true }]);
  const darkPixels = [...image.pixels].filter((value) => value < 60).length;
  assert.ok(darkPixels > 500, "badges and frames were drawn");
  assert.deepEqual(image.pixels.subarray((215 * 400 + 198) * 3, (215 * 400 + 198) * 3 + 3), Buffer.from([208, 28, 28]), "a flagged step is framed in red");
  const drawn = badge(image, 395, 295, 7);
  assert.ok(drawn.x + drawn.width <= 400 && drawn.y + drawn.height <= 300, "a badge at the edge stays inside");
  const view = viewAround(image, [{ left: 350, top: 250, right: 390, bottom: 290 }], { minWidth: 200, minHeight: 100 });
  assert.ok(view && view.x >= 0 && view.x + view.width <= 400 && view.y + view.height <= 300);
  const small = downscale({ width: 2048, height: 1024, pixels: Buffer.alloc(2048 * 1024 * 3, 128) }, 1024);
  assert.deepEqual([small.width, small.height, small.pixels[0]], [1024, 512, 128]);
});

test("a baseline flags a step that now focuses something else or moved far, and nothing when the order holds", async () => {
  const { baselineDrift, focusSignature } = await import("../src/baseline.ts");
  const report = (steps: [number, string, string, number][]) => asRun({ case: "c", navigation: steps.map(([number, after, name, top]) => ({ number, key: "Tab", after, context: { focused: true, accessibleName: name, box: { left: 0, top } } })) });
  const saved = focusSignature(report([[1, "button#a", "Save", 0], [2, "button#b", "Send", 50], [3, "a#c", "Help", 100]]));
  assert.deepEqual(baselineDrift(saved, focusSignature(report([[1, "button#a", "Save", 10], [2, "button#b", "Send", 55], [3, "a#c", "Help", 100]]))), []);
  const drift = baselineDrift(saved, focusSignature(report([[1, "button#a", "Save", 0], [2, "a#c", "Help", 50], [3, "a#c", "Help", 600]])));
  assert.deepEqual(drift.map(({ step, kind }) => [step, kind]), [[2, "element"], [3, "moved"]]);
});
