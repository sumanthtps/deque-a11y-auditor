import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MockLanguageModelV3 } from "ai/test";
import { controlAssertions, judgeSpeech, reviewReport } from "../src/ai-recipes.ts";
import {
  chooseReports, effectivePriorities, fetchReports, humanResults, scored, judgeAssertion, loadPlans, markdownReport, maximalPhrases, parseCsv, recall, scenarioKey, serveFolder, summarizeAccuracy,
  heardCheckSummary, heardStep,
} from "../src/aria-at.ts";
import { containsPhrase } from "../src/checkpoints.ts";
import { splitBatches } from "../src/screen-readers.ts";
import type { AccuracyRow, ApiReport, HumanResult } from "../src/aria-at.ts";
import type { AiModel } from "../src/ai-models.ts";
import { asRun, generated } from "./helpers.ts";

// Fixtures hold only the fields a test reads.
const asRows = (value: unknown) => value as AccuracyRow[];
const asHuman = (value: unknown) => value as HumanResult;

test("a Guidepup batch keeps its parts and the whole, so a two-sentence message can still match", () => {
  const phrases = splitBatches(["Report saved. Undo available.", "Save, button"]);
  assert.deepEqual(phrases, ["Report saved", "Undo available.", "Report saved. Undo available.", "Save, button"]);
  assert.equal(containsPhrase(phrases, "Report saved. Undo available."), true);
  assert.equal(containsPhrase(splitBatches(["Report saved"]), "Report saved"), true);
});

test("CSV fields keep commas, quotes, and line breaks", () => {
  const rows = parseCsv('testId,title,assertions\r\na,"Say ""hi"", then go","x y"\nb,"two\nlines",\n');
  assert.deepEqual(rows, [{ testId: "a", title: 'Say "hi", then go', assertions: "x y" }, { testId: "b", title: "two\nlines", assertions: "" }]);
});

test("the plan loader finds Tab scenarios and the page that runs their setup", async () => {
  const root = await mkdtemp(join(tmpdir(), "aria-at-"));
  try {
    const data = join(root, "tests", "apg", "checkbox", "data");
    await mkdir(data, { recursive: true });
    await writeFile(join(data, "tests.csv"), "testId,title,presentationNumber,setupScript\nnav,Navigate forwards to a checkbox,1,setFocusBeforeCheckbox\nread,Read the checkbox,2,\n");
    await writeFile(join(data, "nvda-commands.csv"), "testId,command,settings\nnav,tab,browseMode\nnav,tab,focusMode\nnav,down,browseMode\nread,shift+tab,\n");
    await writeFile(join(data, "voiceover_macos-commands.csv"), "testId,command,settings\nnav,ctrl+opt+right,\n");
    await writeFile(join(data, "references.csv"), "refId,type,value,linkText\nreference,metadata,reference/2025-10-2/checkbox.html,Page\n");
    const [plan] = await loadPlans(root, "nvda");
    assert.equal(plan.directory, "apg/checkbox");
    assert.deepEqual(plan.scenarios.map(({ key, page }) => [key, page]), [
      ["Tab", "apg/checkbox/reference/2025-10-2/checkbox.setFocusBeforeCheckbox.html"],
      ["Shift+Tab", "apg/checkbox/reference/2025-10-2/checkbox.html"],
    ]);
    assert.deepEqual(await loadPlans(root, "voiceover"), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const report = (id: string, browser: string, outputs: [string, string, boolean?][]): ApiReport => ({
  id, browser: { key: browser }, testPlanVersion: { testPlan: { directory: "apg/checkbox" } },
  finalizedTestResults: [{
    test: { title: "Navigate forwards to a checkbox" }, atVersion: { name: "2025.2" }, browserVersion: { name: "140" },
    scenarioResults: outputs.map(([command, output, untestable = false]) => ({
      output, untestable, scenario: { commands: [{ text: command }] },
      assertionResults: [{ passed: true, assertion: { text: "Role 'checkbox' is conveyed", priority: "MUST" } }, { passed: null, assertion: { text: "Ignored" } }],
    })),
  }],
});

test("an assertion that ARIA-AT makes optional or excludes for one key is not scored", () => {
  const assertions = [
    { assertionId: "roleHeading", priority: "1", assertionStatement: "Role 'heading' is conveyed" },
    { assertionId: "nameAbout", priority: "1", assertionStatement: "Name 'About' is conveyed" },
    { assertionId: "listBoundary", priority: "3", assertionStatement: "List boundary is conveyed" },
    { assertionId: "unused", priority: "1", assertionStatement: "Unused" },
  ];
  const priorities = effectivePriorities(assertions, "roleHeading nameAbout 0:listBoundary", "3:roleHeading");
  assert.deepEqual(priorities, { "role heading is conveyed": 3, "name about is conveyed": 1, "list boundary is conveyed": 0 });
  const scenario = { priorities };
  assert.deepEqual(["Role 'heading' is conveyed", "Name 'About' is conveyed", "List boundary is conveyed", "Something new"].map((text) => scored(scenario, text)), [false, true, false, true]);
  const summary = summarizeAccuracy(asRows([{ human: { output: "About" }, captured: ["About"], recall: 1, assertions: [
    { scored: true, human: true, fromHumanOutput: true, fromCapture: true }, { scored: false, human: true, fromHumanOutput: false, fromCapture: false },
  ] }]));
  assert.equal(summary.ruleAgreementOnCapture, 1);
  assert.equal(summary.notScored, 1);
});

test("human results come from the Chrome report and only from Tab or Shift+Tab", () => {
  const results = humanResults([
    report("9", "firefox", [["Tab", "Firefox output"]]),
    report("3", "chrome", [["Down Arrow", "Not a Tab command"], ["Tab (browse mode on)", "Lettuce check box not checked"], ["Tab (focus mode on)", "Second mode"], ["Shift+Tab", "", false]]),
  ]);
  const key = scenarioKey("apg/checkbox", { title: "Navigate forwards to a checkbox", key: "Tab" });
  assert.equal(results.size, 1);
  assert.equal(results.get(key)!.output, "Lettuce check box not checked");
  assert.equal(results.get(key)!.reportId, "3");
  assert.deepEqual(results.get(key)!.assertions, [{ text: "Role 'checkbox' is conveyed", priority: "MUST", passed: true }]);
});

test("recall counts the words a person heard that the capture also holds", () => {
  assert.equal(recall("Lettuce check box not checked", "Lettuce, check box, not checked"), 1);
  assert.equal(recall("Lettuce check box not checked", "Lettuce check box checked"), 0.8);
  assert.equal(recall("\uFFFCLettuce", "Lettuce"), 1);
  assert.equal(recall("W3C website link", "W 3C website, link"), 1);
  assert.equal(recall("including J.P.E. Hartmann", "including J dot P dot E. Hartmann"), 1);
  assert.equal(recall("the dot com page", "the dot com page"), 1, "A spoken word 'dot' stays between longer words");
  assert.equal(recall("", "anything"), null);
  assert.equal(recall("Print Page button\nYou are currently on a button. To click this button, press Control-Option-Space.", "Print Page button"), 1);
  assert.equal(judgeAssertion("Role 'checkbox' is conveyed", "Lettuce You are currently on a checkbox."), false);
  assert.deepEqual(maximalPhrases(["Report saved", "Report saved. Undo", "Undo", " Report saved. Undo "]), ["Report saved. Undo"]);
});

test("the phrase judge decides ARIA-AT assertions the way a person reads them", () => {
  const nvda = "Sandwich Condiments grouping list with 5 items Lettuce check box not checked";
  assert.equal(judgeAssertion("Role 'checkbox' is conveyed", nvda), true);
  assert.equal(judgeAssertion("Name of the checkbox, 'Lettuce', is conveyed", nvda), true);
  assert.equal(judgeAssertion("State of the checkbox, 'not checked', is conveyed", nvda), true);
  assert.equal(judgeAssertion("State of the checkbox, 'checked', is conveyed", nvda), false, "'not checked' is not 'checked'");
  assert.equal(judgeAssertion("Name of the group, 'Sandwich Condiments', is conveyed", nvda), true);
  assert.equal(judgeAssertion("List boundary is conveyed", nvda), true);
  assert.equal(judgeAssertion("Group boundary is conveyed", "Lettuce check box"), false);
  assert.equal(judgeAssertion("Role 'radio button' is conveyed", "Lettuce, unticked, tick box"), false);
  assert.equal(judgeAssertion("Role 'checkbox' is conveyed", "Lettuce, unticked, tick box"), true);
  assert.equal(judgeAssertion("State 'not checked' is conveyed", "Lettuce, unticked, tick box"), true);
  assert.equal(judgeAssertion("Position of the radio button, 2, is conveyed", "Thick crust radio button 2 of 3"), true);
  assert.equal(judgeAssertion("Numeric value, '5', is not conveyed", "Temperature slider 5"), null, "Depends on how the rest was heard");
  assert.equal(judgeAssertion("Name 'W3C website' is conveyed", "W 3C website, link"), true);
  assert.equal(judgeAssertion("Text of the tab panel, 'Danish countrymen, including J.P.E. Hartmann.', is conveyed", "his Danish countrymen, including J dot P dot E. Hartmann."), true);
  assert.equal(judgeAssertion("State of the radio button, 'unchecked', is conveyed", "Regular crust, radio button, not checked, 1 of 3"), true);
  assert.equal(judgeAssertion("State of the radio button, 'checked', is conveyed", "Thin crust selected radio button, 3 of 3"), true);
  assert.equal(judgeAssertion("Row number of the cell, '1', is conveyed", "01-Jan-16, row 2, Date, column 1"), false);
  assert.equal(judgeAssertion("Column number of the cell, '1', is conveyed", "01-Jan-16, row 2, Date, column 1"), true);
  assert.equal(judgeAssertion("Role 'grid' is conveyed", "Transactions, table"), false);
  assert.equal(judgeAssertion("Role 'tab list' is conveyed", "Maria Ahlefeldt selected tab, 1 of 4 Danish Composers tab group"), true);
  assert.equal(judgeAssertion("Screen reader switched from reading mode to interaction mode|{screenReader} switched", nvda), null);
  assert.equal(judgeAssertion("The ability to enter or edit text is conveyed", "edit"), null);
});

test("the summary separates capture errors from judging errors", () => {
  const rows = [
    { directory: "apg/checkbox", title: "A", key: "Tab", human: { output: "Lettuce check box" }, captured: ["Lettuce check box"], recall: 1,
      assertions: [{ human: true, fromHumanOutput: true, fromCapture: true, fromAi: null }, { human: false, fromHumanOutput: false, fromCapture: true, fromAi: null }] },
    { directory: "apg/checkbox", title: "B", key: "Tab", human: { output: "Lettuce" }, captured: [], recall: 0, error: "timeout",
      assertions: [{ human: true, fromHumanOutput: true, fromCapture: false, fromAi: null }] },
    { directory: "apg/checkbox", title: "C", key: "Tab", human: null, captured: [], recall: null, assertions: [] },
  ];
  const summary = summarizeAccuracy(asRows(rows));
  assert.equal(summary.withHumanResult, 2);
  assert.equal(summary.captureRate, 0.5);
  assert.equal(summary.meanRecall, 0.5);
  assert.equal(summary.ruleAgreementOnHumanOutput, 1);
  assert.equal(summary.ruleAgreementOnCapture, 1 / 3);
  assert.equal(summary.missedByCapture, 1);
  assert.equal(summary.falseAlarmsOnCapture, 1);
  assert.equal(summary.aiJudged, 0);
  assert.equal(summary.disagreementsFromCapture, 2);
  assert.equal(summary.disagreementsOnOwnOutput, 0);
  const markdown = markdownReport({ at: "nvda", summary, rows: asRows(rows), meta: { setup: null, reports: 1, source: "test", browser: "Chromium" } });
  assert.match(markdown, /Speech captured \| 50% \(1\)/);
  assert.match(markdown, /AI checks .* \| not run/);
});

test("reports are listed, one per plan is chosen, and each is read on its own; errors are reported", async () => {
  const fetcher = async () => new Response(JSON.stringify({ errors: [{ message: "Cannot query field" }] }), { status: 400 });
  await assert.rejects(fetchReports("nvda", { fetcher }), /HTTP 400.*Cannot query field/);
  const asked: Record<string, string>[] = [];
  const ok = async (_url: unknown, request?: RequestInit) => {
    const { query, variables } = JSON.parse(String(request!.body)) as { query: string; variables: Record<string, string> };
    asked.push(variables);
    if (query.includes("AccuracyReportList")) {
      return new Response(JSON.stringify({ data: { testPlanReports: [
        { id: "5", browser: { key: "firefox" }, testPlanVersion: { testPlan: { directory: "apg/checkbox" } } },
        { id: "3", browser: { key: "chrome" }, testPlanVersion: { testPlan: { directory: "apg/checkbox" } } },
        { id: "4", browser: { key: "chrome" }, testPlanVersion: { testPlan: { directory: "apg/switch" } } },
      ] } }));
    }
    return new Response(JSON.stringify({ data: { testPlanReport: { id: variables.id } } }));
  };
  assert.deepEqual(await fetchReports("nvda", { fetcher: ok, directories: ["apg/checkbox"] }), [{ id: "3" }]);
  assert.deepEqual(asked, [{ atId: "2" }, { id: "3" }]);
  assert.deepEqual(chooseReports([{ id: "9", browser: { key: "safari_macos" }, testPlanVersion: { testPlan: { directory: "apg/a" } } }, { id: "10", browser: { key: "safari_macos" }, testPlanVersion: { testPlan: { directory: "apg/a" } } }]).map(({ id }) => id), ["10"]);
});

test("the test page server stays inside its folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "aria-at-serve-"));
  await writeFile(join(root, "page.html"), "<title>ok</title>");
  const server = await serveFolder(root);
  try {
    assert.equal(await (await fetch(new URL("page.html", server.url))).text(), "<title>ok</title>");
    assert.equal((await fetch(new URL("missing.html", server.url))).status, 404);
    assert.notEqual((await fetch(`${server.url}..%2F..%2Fetc%2Fpasswd`)).status, 200);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

function mocked(output: unknown) {
  return new MockLanguageModelV3({
    doGenerate: async () => generated(JSON.stringify(output)),
  });
}

test("the AI judge returns one verdict per assertion, in order, and marks gaps", async () => {
  const model = mocked({ verdicts: [{ index: 1, holds: false, reason: "No state was spoken." }, { index: 0, holds: true, reason: "Said tick box." }] });
  const verdicts = await judgeSpeech({ model, screenReader: "voiceover", speech: ["Lettuce, tick box"], assertions: ["Role 'checkbox' is conveyed", "State 'not checked' is conveyed", "Name 'Lettuce' is conveyed"] });
  assert.deepEqual(verdicts.map(({ conveyed }) => conveyed), [true, false, null]);
  assert.match(JSON.stringify(model.doGenerateCalls[0].prompt), /tick box/);
});

test("the AI review adds a second opinion and never changes a result", async () => {
  let call = 0;
  const model = new MockLanguageModelV3({
    doGenerate: async () => generated(JSON.stringify(call++ === 0
      ? { verdicts: [{ index: 0, holds: true, reason: "ok" }, { index: 1, holds: false, reason: "Only 'clickable' was said." }] }
      : { meaningful: false, problems: ["The role is missing."], suggestion: "Save, button" }), 1),
  });
  assert.deepEqual(controlAssertions({ name: ["Save"], role: ["button"], reject: ["dimmed"] }), ["Name 'Save' is conveyed", "Role 'button' is conveyed", "'dimmed' is not conveyed"]);
  const audit = asRun({ screenReader: "nvda", checks: [
    { id: "4.1.2.a", step: 1, result: "inconclusive", expected: { name: ["Save"], role: ["button"] }, announcements: ["Save clickable"] },
    { id: "2.4.3.a", step: 1, result: "pass" },
  ] });
  assert.equal(await reviewReport(audit, { model }), 1);
  assert.equal(audit.checks![0].result, "inconclusive");
  assert.equal(audit.checks![0].aiReview?.assertions?.[1].conveyed, false);
  assert.equal(audit.checks![0].aiReview?.announcement?.suggestion, "Save, button");
  assert.equal(audit.checks![1].aiReview, undefined);
});

test("a full accuracy run below a threshold fails the gate", async () => {
  const { belowThresholds } = await import("../src/aria-at.ts");
  assert.deepEqual(belowThresholds({ meanRecall: 0.95, ruleAgreementOnCapture: 0.97 }, { meanRecall: 0.94, ruleAgreementOnCapture: 0.96 }), []);
  assert.deepEqual(belowThresholds({ meanRecall: 0.93, ruleAgreementOnCapture: 0.97 }, { meanRecall: 0.94 }), ["meanRecall is 0.930, below 0.94."]);
  assert.equal(belowThresholds({}, { captureRate: 0.98 }).length, 1);
});

test("the checks on heard speech are measured on ARIA-AT's correct examples, from what the person confirmed", () => {
  const human = (output: string, assertions: [string, boolean?][]) => asHuman({ output, assertions: assertions.map(([text, passed = true]) => ({ text, passed })) });
  const checkbox = human("Lettuce, check box, not checked", [["Role 'checkbox' is conveyed"], ["Name 'Lettuce' is conveyed"], ["State of the checkbox, 'not checked', is conveyed"]]);
  assert.deepEqual(heardStep(checkbox), { name: "Lettuce", role: "checkbox", popup: false, states: { checked: false } });
  // A fact the person did not confirm is left out, so it cannot raise a finding.
  assert.deepEqual(heardStep(human("Lettuce", [["Role 'checkbox' is conveyed", false], ["Name 'Lettuce' is conveyed"]])), { name: "Lettuce", role: null, popup: false, states: {} });
  assert.deepEqual(heardStep(human("Actions, menu button", [["Role 'menu button' is conveyed"], ["Name 'Actions' is conveyed"]]))!.popup, true);
  const rows = [
    { human: checkbox, captured: ["Lettuce check box not checked"] },
    { human: human("Close button button", [["Role 'button' is conveyed"], ["Name 'Close' is conveyed"]]), captured: ["Close button"] },
    { human: null, captured: [] },
  ];
  const summary = heardCheckSummary(asRows(rows));
  assert.equal(summary.checked, 2);
  assert.deepEqual([summary.onHuman, summary.onCapture], [1, 0]);
  assert.deepEqual(summary.onHumanByRule, { "sr-said-twice": 1 });
});
