import assert from "node:assert/strict";
import { test } from "node:test";
import { commandLine, readVerapdf } from "../src/pdf-check.ts";

test("veraPDF reports are read whatever their version's shape", () => {
  const recent = { report: { jobs: [{ validationResult: [{ compliant: false, details: { failedRules: 3, ruleSummaries: [{ status: "FAILED", clause: "7.1", description: "Content is not tagged" }, { status: "PASSED", clause: "7.2" }] } }] }] } };
  assert.deepEqual(readVerapdf(recent), { compliant: false, failedRules: 3, clauses: ["7.1 Content is not tagged"] });
  const older = JSON.stringify({ report: { jobs: [{ validationResult: { compliant: true, details: { failedRules: 0 } } }] } });
  assert.deepEqual(readVerapdf(older), { compliant: true, failedRules: 0, clauses: [] });
  assert.equal(readVerapdf({}).compliant, null, "no result found");
});

test("on Windows the veraPDF command runs through cmd.exe with every part quoted", () => {
  const line = commandLine("C:\\Program Files\\veraPDF\\verapdf.bat", ["--format", "json", "C:\\Users\\Jane Doe\\1.pdf"], "win32", { ComSpec: "C:\\Windows\\system32\\cmd.exe" });
  assert.equal(line.file, "C:\\Windows\\system32\\cmd.exe");
  assert.deepEqual(line.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.equal(line.args[3], '""C:\\Program Files\\veraPDF\\verapdf.bat" "--format" "json" "C:\\Users\\Jane Doe\\1.pdf""');
  assert.equal(line.options.windowsVerbatimArguments, true);
  assert.deepEqual(commandLine("verapdf", ["--version"], "linux"), { file: "verapdf", args: ["--version"], options: {} });
});
