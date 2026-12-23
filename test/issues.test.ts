import assert from "node:assert/strict";
import test from "node:test";
import { issueList, issueTotals, markupPattern } from "../src/issues.ts";
import type { Check, RuleInfo, RunEntry } from "../src/types.ts";
import { asCheck, asRun } from "./helpers.ts";

const rule = (help: string, severity = "Serious") => ({ help, severity }) as RuleInfo;
const check = (fields: Partial<Check> & { help?: string }) => asCheck({ step: 1, result: "fail", foundBy: "axe-core", rule: rule(fields.help ?? fields.id ?? ""), ...fields });
const run = (name: string, checks: Check[], extra = {}): RunEntry => ({ run: asRun({ case: name, checks, navigation: [], ...extra }), source: "x.json" });

test("markup that differs only in ids, numbers, and text is one pattern", () => {
  assert.equal(markupPattern('<button class="kebab" id="row-1" aria-label="Menu 1">⋮</button>'), markupPattern('<button class="kebab" id="row-12" aria-label="Menu 12">⋮</button>'));
  assert.notEqual(markupPattern('<button class="kebab">'), markupPattern('<button class="close">'));
  assert.equal(markupPattern("Restricted evidence"), "");
});

test("twelve copies of one button are one issue with twelve places", () => {
  const checks = Array.from({ length: 12 }, (_, index) => check({ id: "button-name", checkpoint: "4.1.2.a", selector: JSON.stringify([`tr:nth-child(${index + 1}) .kebab`]), sourceCode: '<button class="kebab">' }));
  const [issue, ...rest] = issueList([run("/", checks)]);
  assert.equal(rest.length, 0);
  assert.equal(issue.count, 12);
  assert.equal(issue.groups.length, 1);
  assert.equal(issue.groups[0].count, 12);
});

test("one element found by several checks for one checkpoint is one place", () => {
  const selector = JSON.stringify(["#email"]);
  const issues = issueList([
    run("/", [
      check({ id: "label", checkpoint: "4.1.2.a", selector, sourceCode: "<input id=email>" }),
      check({ id: "sr-read-without-name", checkpoint: "4.1.2.a", selector, sourceCode: "<input id=email>", foundBy: "Page scan", result: "needs-review", summary: "Read as edit text with no name." }),
    ]),
    run("/ read by VoiceOver", [check({ id: "sr-control-not-read", checkpoint: "4.1.2.a", selector, sourceCode: "<input id=email>", foundBy: "VoiceOver", result: "needs-review", summary: "VoiceOver said only edit text." })], { page: "/" }),
  ]);
  assert.equal(issues.length, 1);
  const [issue] = issues;
  assert.equal(issue.id, "label", "The failing axe-core finding leads");
  assert.deepEqual(issue.places[0].also.map(({ id }) => id), ["sr-read-without-name", "sr-control-not-read"]);
  assert.deepEqual(issue.foundBy, ["axe-core", "Page scan", "VoiceOver"]);
  assert.deepEqual(issue.pages, ["/"], "A reader run counts for the page it read");
});

test("a better finding found later leads and keeps the earlier one's words", () => {
  const selector = JSON.stringify(["#x"]);
  const [issue] = issueList([run("/", [
    check({ id: "sr-opened-silently", checkpoint: "4.1.2.a", selector, foundBy: "Page scan", result: "needs-review", summary: "Opens without aria-expanded." }),
    check({ id: "button-name", checkpoint: "4.1.2.a", selector, summary: "No name." }),
  ])]);
  assert.equal(issue.id, "button-name");
  assert.deepEqual(issue.places[0].also.map(({ id, summary }) => [id, summary]), [["sr-opened-silently", "Opens without aria-expanded."]]);
});

test("the same component on several pages is one place, and issues sort worst first", () => {
  const header = { checkpoint: "4.1.2.a", selector: JSON.stringify(["header .bell"]), sourceCode: '<button class="bell">' };
  const issues = issueList([
    run("/", [check({ id: "button-name", ...header, rule: rule("Buttons need names", "Critical") }), check({ id: "region", checkpoint: "1.3.1.a", result: "advisory", selector: '["main"]', rule: rule("Content in landmarks", "Moderate") })]),
    run("/about", [check({ id: "button-name", ...header, rule: rule("Buttons need names", "Critical") }), check({ id: "sr-link-purpose", checkpoint: "2.4.4.a", result: "needs-review", selector: '["a"]' })]),
  ]);
  assert.deepEqual(issues.map(({ id }) => id), ["button-name", "sr-link-purpose", "region"]);
  assert.equal(issues[0].count, 1);
  assert.deepEqual(issues[0].pages, ["/", "/about"]);
  assert.deepEqual(issueTotals(issues).results, { fail: 1, "needs-review": 1, advisory: 1, waived: 0 });
});

test("restricted evidence is never merged by its placeholder text", () => {
  const hidden = { checkpoint: "4.1.2.a", selector: "Restricted evidence", sourceCode: "Restricted evidence" };
  const [issue] = issueList([run("Page 1", [check({ id: "button-name", ...hidden, step: 1 }), check({ id: "button-name", ...hidden, step: 2 })])]);
  assert.equal(issue.count, 2);
});

test("two pages with the same selector for different pictures keep both places", () => {
  const picture = (src: string) => check({ id: "image-alt", checkpoint: "1.1.1.b", selector: '["main > img"]', sourceCode: `<img src="${src}">` });
  const [issue] = issueList([run("/a", [picture("a.png")]), run("/b", [picture("b.png")])]);
  assert.equal(issue.count, 2);
  assert.deepEqual(issue.places.map(({ pages }) => pages), [["/a"], ["/b"]]);
});

test("an element's plain name splits into what it is and where, even when its name holds a comma", async () => {
  const { elementParts } = await import("../src/issue-report.ts");
  assert.deepEqual(elementParts('button "Save, close", row "Jane Doe", column "Actions"'), { what: 'button "Save, close"', where: 'row "Jane Doe", column "Actions"' });
  assert.deepEqual(elementParts('link "Help" , under "Footer"'), { what: 'link "Help" ', where: 'under "Footer"' });
  assert.deepEqual(elementParts("button with no name"), { what: "button with no name", where: "" });
});
