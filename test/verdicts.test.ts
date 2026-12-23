import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addReasons, applyWaivers, loadWaivers, type Waiver } from "../src/verdicts.ts";
import { asCheck, asRun } from "./helpers.ts";

test("every check gets a reason, and a reason already given is kept", () => {
  const checks = addReasons([
    { id: "2.4.3.a", result: "pass", expected: "#refresh" },
    { id: "4.1.2.a", result: "pass", announcements: ["Refresh results, button"] },
    { id: "4.1.2.a", result: "fail", reason: "Computed semantics did not match." },
    { id: "label", rule: {}, result: "fail", summary: "Form elements must have labels\nFix this" },
  ].map(asCheck));
  assert.match(checks[0].reason!, /Focus reached #refresh/);
  assert.match(checks[1].reason!, /"Refresh results, button"/);
  assert.equal(checks[2].reason, "Computed semantics did not match.");
  assert.equal(checks[3].reason, "Form elements must have labels");
});

test("a waiver marks matching findings until it expires, then they count again", () => {
  const run = () => asRun({ target: "https://example.com/careers/1", checks: [
    { id: "color-contrast", result: "fail", selector: '["#legacy-banner"]' },
    { id: "color-contrast", result: "fail", selector: '["#footer"]' },
    { id: "label", result: "fail", selector: '["#q"]' },
  ] });
  const waiver = { rule: "color-contrast", selector: "#legacy-banner", page: "https://example.com/careers*", reason: "Replaced in March", owner: "web", expires: "2027-03-31" };
  const live = run();
  assert.deepEqual(applyWaivers(live, [waiver], new Date("2027-01-10")), []);
  assert.deepEqual(live.checks.map(({ result }) => result), ["waived", "fail", "fail"]);
  assert.equal(live.checks[0].waived!.was, "fail");
  const late = run();
  assert.equal(applyWaivers(late, [waiver], new Date("2027-04-02")).length, 1);
  assert.deepEqual(late.checks.map(({ result }) => result), ["fail", "fail", "fail"]);
  assert.equal(late.checks[0].expiredWaiver!.expires, "2027-03-31");
  const elsewhere = asRun({ ...run(), target: "https://example.com/home" });
  applyWaivers(elsewhere, [waiver], new Date("2027-01-10"));
  assert.equal(elsewhere.checks[0].result, "fail", "a waiver for one page does not apply on another");
});

test("only decided findings can be waived, and every waiver needs a real end date", async () => {
  const run = asRun({ checks: [{ id: "kb-trap", result: "needs-review" }, { id: "kb-trap", result: "inconclusive" }, { id: "kb-trap", result: "advisory" }] });
  applyWaivers(run, [{ rule: "kb-trap", reason: "Known", expires: "2099-01-01" }], new Date("2027-01-01"));
  assert.deepEqual(run.checks.map(({ result }) => result), ["needs-review", "inconclusive", "waived"]);
  const folder = await mkdtemp(join(tmpdir(), "waivers-"));
  for (const expires of [undefined, "31/03/2027", "2027-02-30"]) {
    await writeFile(join(folder, "w.json"), JSON.stringify({ waivers: [{ rule: "label", reason: "Known", expires }] }));
    await assert.rejects(loadWaivers(join(folder, "w.json")), /end date/);
  }
  const forever = asRun({ checks: [{ id: "label", result: "fail" }] });
  applyWaivers(forever, [{ rule: "label", reason: "Known" } as Waiver], new Date("2027-01-01"));
  assert.equal(forever.checks[0].result, "fail", "a waiver without a date does not apply");
});
