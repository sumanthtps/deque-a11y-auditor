import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chosenReader, defaultRole, evidenceMode } from "../src/auto.ts";
import { loadDotEnv } from "../src/env.ts";

test("auto signs in as the interviewer when the interviewer's email and password are set", () => {
  const env = { HR_INTERVIEWER_EMAIL: "a@example.com", HR_INTERVIEWER_PASSWORD: "x" };
  assert.equal(defaultRole({}, env), "interviewer");
  assert.equal(defaultRole({}, { HR_INTERVIEWER_EMAIL: "a@example.com" }), null);
  assert.equal(defaultRole({ "signed-out": true }, env), null);
  assert.equal(defaultRole({ role: "candidate" }, env), "candidate");
  assert.equal(defaultRole({}, { ...env, A11Y_ROLE: "candidate" }), "candidate");
  assert.equal(defaultRole({}, { HR_CANDIDATE_NAME: "n", HR_CANDIDATE_EMAIL: "c@example.com" }), null, "A candidate needs an interview link, so it is never chosen by itself");
  assert.equal(defaultRole({ "storage-state": "x.json" }, env), null, "A saved session must say whose it is");
  const site = { ...env, BASE_URL: "https://www.hackerrank.com" };
  assert.equal(defaultRole({}, site, new URL("https://www.hackerrank.com/work")), "interviewer");
  assert.equal(defaultRole({}, site, new URL("https://example.org/")), null, "No sign-in for a page on another site");
});

test("auto listens with VoiceOver on a Mac and NVDA on Windows unless told not to", () => {
  assert.equal(chosenReader({}, "darwin"), "VoiceOver");
  assert.equal(chosenReader({}, "win32"), "NVDA");
  assert.equal(chosenReader({}, "linux"), null);
  assert.equal(chosenReader({ "screen-reader": false }, "darwin"), null);
  assert.equal(chosenReader({ voiceover: true }, "darwin"), "VoiceOver");
  assert.throws(() => chosenReader({ voiceover: true }, "linux"), /needs a Mac/);
  assert.throws(() => chosenReader({ nvda: true }, "darwin"), /needs Windows/);
});

test("signed-in evidence is private unless masked is asked for", () => {
  assert.equal(evidenceMode({}, true, {}), "private");
  assert.equal(evidenceMode({}, false, {}), "masked");
  assert.equal(evidenceMode({}, true, { A11Y_EVIDENCE: "masked" }), "masked");
  assert.equal(evidenceMode({ "masked-evidence": true }, true, {}), "masked");
  assert.equal(evidenceMode({ "private-evidence": true }, false, { A11Y_EVIDENCE: "masked" }), "private");
  assert.throws(() => evidenceMode({}, true, { A11Y_EVIDENCE: "open" }), /private or masked/);
});

test(".env is read only by a command started from src/, and the shell wins", async () => {
  const folder = await mkdtemp(join(tmpdir(), "deque-env-"));
  const file = join(folder, ".env");
  await writeFile(file, "DEQUE_ENV_TEST_A=from-file\nDEQUE_ENV_TEST_B=from-file\n");
  process.env.DEQUE_ENV_TEST_B = "from-shell";
  try {
    assert.equal(loadDotEnv({ file, entry: new URL(import.meta.url).pathname }), null, "A test is not a command");
    assert.equal(process.env.DEQUE_ENV_TEST_A, undefined);
    assert.equal(loadDotEnv({ file, entry: new URL("../src/auto.ts", import.meta.url).pathname }), file);
    assert.equal(process.env.DEQUE_ENV_TEST_A, "from-file");
    assert.equal(process.env.DEQUE_ENV_TEST_B, "from-shell");
    assert.equal(loadDotEnv({ file: join(folder, "none"), entry: new URL("../src/auto.ts", import.meta.url).pathname }), null, "No file is fine");
    assert.throws(() => loadDotEnv({ env: { ...process.env, A11Y_ENV_FILE: join(folder, "none") }, entry: new URL("../src/auto.ts", import.meta.url).pathname }), /does not exist/);
  } finally {
    delete process.env.DEQUE_ENV_TEST_A;
    delete process.env.DEQUE_ENV_TEST_B;
  }
});

test("the time left while the screen reader reads is said the way people say it", async () => {
  const { duration } = await import("../src/auto.ts");
  assert.equal(duration(40_000), "40 seconds");
  assert.equal(duration(200_000), "3 minutes");
  assert.equal(duration(70 * 60_000), "1 hour 10 minutes");
  assert.equal(duration(120 * 60_000), "2 hours");
});
