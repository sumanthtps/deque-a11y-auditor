// Every `needs.<job>.outputs.<name>` used in a workflow must name a job that
// exists and an output that job declares. An undeclared output is an empty
// string, so a matrix built from it fails before the job starts, and GitHub
// shows no check for that job at all, only a failed run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const folder = new URL("../.github/workflows/", import.meta.url);

function jobsOf(text: string) {
  const lines = text.split("\n");
  const start = lines.findIndex((line: string) => /^jobs:\s*$/.test(line));
  const jobs = new Map();
  if (start < 0) return jobs;
  let job = null;
  let inOutputs = false;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const name = line.match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (name) {
      job = { outputs: new Set() };
      jobs.set(name[1], job);
      inOutputs = false;
      continue;
    }
    if (!job) continue;
    if (/^ {4}outputs:\s*$/.test(line)) { inOutputs = true; continue; }
    if (/^ {4}\S/.test(line)) { inOutputs = false; continue; }
    const output = inOutputs && line.match(/^ {6}([A-Za-z0-9_-]+):/);
    if (output) job.outputs.add(output[1]);
  }
  return jobs;
}

for (const file of readdirSync(folder).filter((name) => /\.ya?ml$/.test(name))) {
  test(`${file}: every job output it reads is declared`, () => {
    const text = readFileSync(new URL(file, folder), "utf8");
    const jobs = jobsOf(text);
    for (const [, job, output] of text.matchAll(/needs\.([A-Za-z0-9_-]+)\.outputs\.([A-Za-z0-9_-]+)/g)) {
      assert.ok(jobs.has(job), `${file} reads outputs of a job called ${job}, which does not exist`);
      assert.ok(jobs.get(job).outputs.has(output), `${file} reads needs.${job}.outputs.${output}, but ${job} does not declare ${output}`);
    }
  });
}

test("the checker finds an undeclared output", () => {
  const jobs = jobsOf("jobs:\n  plan:\n    outputs:\n      native: x\n    steps: []\n  run:\n    needs: plan\n");
  assert.deepEqual([...jobs.get("plan").outputs], ["native"]);
  assert.equal(jobs.get("plan").outputs.has("silent"), false);
});
