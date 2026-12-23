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

test("every auto option can come from .env, and the command line wins", async () => {
  const { applyEnvOptions } = await import("../src/auto.ts");
  const env = { A11Y_PAGE: "/work/interviews", A11Y_OUTPUT: "results/hr", A11Y_MAX_PAGES: "3", A11Y_READ_PAGES: "all", A11Y_SCREEN_READER: "off", A11Y_ROLE: "signed-out" };
  assert.deepEqual(applyEnvOptions({}, env), { url: "/work/interviews", output: "results/hr", "max-pages": "3", "read-pages": "all", "screen-reader": false, "signed-out": true });
  assert.deepEqual(applyEnvOptions({ url: "/other", "max-pages": "1", "screen-reader": true }, env).url, "/other");
  assert.equal(applyEnvOptions({ "screen-reader": true }, env)["screen-reader"], true, "--screen-reader on the command line wins over A11Y_SCREEN_READER=off");
  assert.equal(applyEnvOptions({ role: "interviewer" }, env)["signed-out"], undefined);
  assert.deepEqual(applyEnvOptions({}, {}), { url: undefined, output: "results/auto", "max-pages": "20", "read-pages": "5" });
  assert.throws(() => applyEnvOptions({}, { A11Y_SCREEN_READER: "yes" }), /on or off/);
  assert.equal(applyEnvOptions({}, { A11Y_PRESS_CONTROLS: "off" })["look-only"], true);
  assert.equal(applyEnvOptions({}, { A11Y_PRESS_CONTROLS: "Off " })["look-only"], true, "Case and spaces do not matter");
  assert.throws(() => applyEnvOptions({}, { A11Y_ROLE: "admin" }), /interviewer, candidate, or signed-out/);
  assert.equal(defaultRole({}, { A11Y_ROLE: "signed-out", HR_INTERVIEWER_EMAIL: "a", HR_INTERVIEWER_PASSWORD: "b" }), null);
});

test("the .env report names keys, never values, and finds a # that cut a value", async () => {
  const { envLines } = await import("../src/env.ts");
  const lines = envLines({ file: "/x/.env", keys: ["BASE_URL", "HR_INTERVIEWER_PASSWORD"], shell: ["BASE_URL"], cut: ["HR_INTERVIEWER_PASSWORD"] }, { want: ["DEQUE_SURELY_UNSET"] });
  assert.match(lines[0], /Settings from \/x\/\.env: BASE_URL, HR_INTERVIEWER_PASSWORD/);
  assert.match(lines[1], /shell also sets BASE_URL.*unset BASE_URL/);
  assert.match(lines[2], /HR_INTERVIEWER_PASSWORD has a # with no quotes/);
  assert.match(lines[3], /Not set: DEQUE_SURELY_UNSET/);
  assert.match(envLines(null)[0], /No \.env file/);
});

test("loading .env records the shell's names and an unquoted #", async () => {
  const folder = await mkdtemp(join(tmpdir(), "deque-env-"));
  const file = join(folder, ".env");
  await writeFile(file, 'DEQUE_T_A=pa#ss\nDEQUE_T_B="q#uoted"\nDEQUE_T_C=value # a comment\nDEQUE_T_D=x\nDEQUE_T_E=#id\n');
  process.env.DEQUE_T_D = "shell";
  try {
    const { envReport } = await import("../src/env.ts");
    loadDotEnv({ file, entry: new URL("../src/auto.ts", import.meta.url).pathname });
    const report = envReport()!;
    assert.deepEqual(report.shell, ["DEQUE_T_D"]);
    assert.deepEqual(report.cut, ["DEQUE_T_A", "DEQUE_T_E"]);
    assert.equal(process.env.DEQUE_T_A, "pa", "This is the cut that the report warns about");
  } finally {
    for (const name of ["DEQUE_T_A", "DEQUE_T_B", "DEQUE_T_C", "DEQUE_T_D", "DEQUE_T_E"]) delete process.env[name];
  }
});
