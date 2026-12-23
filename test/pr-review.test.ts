import assert from "node:assert/strict";
import { test } from "node:test";
import { diffChunks, mergeFindings, reviewMarkdown } from "../src/pr-review.ts";

const diff = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -10,3 +10,4 @@ export function a() {
 const x = 1;
-const y = 2;
+const y = 3;
+const z = 4;
 return x;
diff --git a/docs/b.md b/docs/b.md
--- a/docs/b.md
+++ b/docs/b.md
@@ -1 +1 @@
-old
+new
`;

test("the diff is cut into chunks with new-file line numbers, and only code files are reviewed", () => {
  const { chunks, commentable } = diffChunks(diff);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].file, "src/a.ts");
  assert.deepEqual(chunks[0].lines.map((line: string) => line.trim()), ["10   const x = 1;", "11 + const y = 3;", "12 + const z = 4;", "13   return x;"]);
  assert.deepEqual([...commentable.get("src/a.ts")!], [10, 11, 12, 13]);
  assert.ok(!commentable.has("docs/b.md"));
});

test("findings two models raise near the same line come first", () => {
  const merged = mergeFindings([
    { model: "A", findings: [{ file: "src/a.ts", line: 11, severity: "medium", problem: "y is wrong", fix: "f" }, { file: "src/a.ts", line: 40, severity: "low", problem: "p", fix: "f" }] },
    { model: "B", findings: [{ file: "src/a.ts", line: 13, severity: "high", problem: "y again", fix: "f" }] },
  ]);
  assert.deepEqual(merged.map(({ line, models, severity }) => [line, models, severity]), [[11, ["A", "B"], "high"], [40, ["A"], "low"]]);
  const text = reviewMarkdown(merged, ["A", "B"], []);
  assert.match(text, /two or more models \(1\)/);
  assert.match(text, /one model, to judge \(1\)/);
});

test("added lines that look like headers, a missing final newline, and the trailing empty line keep numbering right", () => {
  const tricky = `diff --git a/src/c.ts b/src/c.ts
--- a/src/c.ts
+++ b/src/c.ts
@@ -1,2 +1,3 @@
 one
+++ counter;
+--- also code
\\ No newline at end of file
`;
  const { chunks, commentable } = diffChunks(tricky);
  assert.deepEqual(chunks[0].lines.map((line: string) => line.trim()), ["1   one", "2 + ++ counter;", "3 + --- also code"]);
  assert.deepEqual([...commentable.get("src/c.ts")!], [1, 2, 3]);
});

test("calibration counts a seeded bug as caught only by a finding near it in the same file", async () => {
  const { calibrationScore } = await import("../src/pr-review.ts");
  const bugs = [{ diff: "a.diff", file: "src/a.ts", line: 6 }, { diff: "b.diff", file: "src/b.ts", line: 8 }];
  const score = calibrationScore(bugs, [
    { model: "A", findings: [{ diff: "a.diff", file: "src/a.ts", line: 7 }, { diff: "b.diff", file: "src/b.ts", line: 30 }] },
    { model: "B", findings: [{ diff: "a.diff", file: "src/a.ts", line: 4 }] },
  ]);
  assert.equal(score.anyJudge, 0.5);
  assert.equal(score.twoOrMore, 0.5);
  assert.deepEqual(score.perModel, { A: 0.5, B: 0.5 });
});
