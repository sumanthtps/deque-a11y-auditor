// Two signed-in roles on the practice HackerRank pages (fixtures/hackerrank-practice): the interviewer signs in
// with an email page and a password page, the candidate enters a name and email, and one journey switches
// between their windows. Checks that sessions are saved and reused, that relative addresses start from
// BASE_URL, and that no credential reaches a report or a session file.
// Browser only by default; --virtual adds the simulated reader; --native uses VoiceOver or NVDA.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

// The fixture server runs in this process, so the scan has to run without blocking it.
const runFile = promisify(execFile);
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuditSession, runAudit } from "../src/audit.ts";
import { serveFolder } from "../src/aria-at.ts";
import { sessionForRole } from "../src/sign-in.ts";
import type { Check } from "../src/types.ts";

const native = process.argv.includes("--native");
const virtual = process.argv.includes("--virtual");
const server = await serveFolder("fixtures");
const folder = await mkdtemp(join(tmpdir(), "a11y-roles-"));
// Practice values only. They must never appear in a saved file.
const secrets = {
  HR_INTERVIEWER_EMAIL: "practice.interviewer@example.com",
  HR_INTERVIEWER_PASSWORD: "practice-password-not-real",
  HR_CANDIDATE_NAME: "Practice Candidate Name",
  HR_CANDIDATE_EMAIL: "practice.candidate@example.com",
};
const env = {
  ...secrets,
  BASE_URL: `${server.url}hackerrank-practice`,
  HR_LOGIN_URL: "login.html",
  HR_INTERVIEWER_SESSION: join(folder, "interviewer.json"),
};
Object.assign(process.env, env);
const leaks = (text: string) => Object.entries(secrets).filter(([, value]) => text.includes(value)).map(([name]) => name);

try {
  // 1. The interviewer signs in once, the session is saved without the password, and the next call reuses it.
  const said: string[] = [];
  const file = await sessionForRole("interviewer", { log: (line) => said.push(line) });
  assert.equal(file, env.HR_INTERVIEWER_SESSION);
  const saved = await readFile(file, "utf8");
  assert.match(saved, /practice_session/, "the session holds the sign-in cookie");
  assert.deepEqual(leaks(saved), [], "the session file holds no credential");
  await sessionForRole("interviewer", { log: (line) => said.push(line) });
  assert.deepEqual(said, ["Interviewer: signed in and saved the session.", "Interviewer: the saved session still works."]);

  // 2. A missing secret is named, and its value is never printed.
  delete process.env.HR_INTERVIEWER_PASSWORD;
  await rm(file);
  await assert.rejects(sessionForRole("interviewer", { log: () => {} }), /Set HR_INTERVIEWER_PASSWORD/);
  process.env.HR_INTERVIEWER_PASSWORD = secrets.HR_INTERVIEWER_PASSWORD;

  // 3. One journey, two windows: the interviewer starts the interview, the candidate joins from the
  //    captured link and raises a hand, and the interviewer carries on where their focus was.
  const label = native ? "native" : virtual ? "virtual" : "browser";
  const session = createAuditSession({ browserOnly: !native && !virtual, readerKind: virtual ? "virtual" : "native" });
  let result;
  try {
    result = await runAudit({ case: "cases/practice-two-roles.json", "browser-only": !native && !virtual, ...(virtual && { reader: "virtual" }), report: join(folder, `roles-${label}.json`) }, session);
  } finally {
    await session.close();
  }
  const { report, reportPath } = result;
  assert.deepEqual(report.errors, [], `the journey ran: ${report.errors.join(" ")}`);
  assert.deepEqual(report.roles!.map(({ name, signIn }) => [name, signIn]), [["interviewer", "interviewer"], ["candidate", "candidate"]]);
  assert.deepEqual(report.captures, [{ step: 3, role: "interviewer", name: "interviewLink" }]);
  assert.equal(report.evidenceMode, "restricted", "signed-in roles keep their evidence private");
  const focus = report.checks.filter((check: Check) => check.id === "2.4.3.a");
  assert.deepEqual(focus.map(({ step, role, result: outcome }) => [step, role, outcome]),
    [[1, "interviewer", "pass"], [2, "interviewer", "pass"], [4, "candidate", "pass"], [5, "candidate", "pass"], [6, "interviewer", "pass"]],
    "each role's focus is where its own steps left it");
  if (native || virtual) {
    const speech = report.checks.filter((check: Check) => ["4.1.2.a", "4.1.3.a"].includes(check.id));
    assert.ok(speech.every((check: Check) => check.result === "pass"), `every announcement was heard in the right window: ${JSON.stringify(speech.map(({ step, id, result: outcome, announcements }) => ({ step, id, outcome, announcements })))}`);
    assert.equal(report.result, "pass");
  } else {
    assert.equal(report.result, "browser-only");
  }
  for (const saved of [reportPath, reportPath.replace(/\.json$/, ".html")]) {
    assert.deepEqual(leaks(await readFile(saved, "utf8")), [], `${saved} holds no credential`);
  }

  // 4. A page scan with --sign-in and a path from BASE_URL, run as the command line does.
  if (!native) {
    const scan = join(folder, "dashboard.json");
    const run = await runFile(process.execPath, ["src/discover.ts", "--url", "dashboard.html", "--role", "interviewer", "--sign-in", "--landing-ready", "#start-interview", "--report", scan], { env: process.env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
      .then(({ stdout, stderr }) => ({ status: 0, stdout, stderr }), (error) => ({ status: error.code, stdout: error.stdout ?? "", stderr: error.stderr ?? String(error) }));
    assert.ok([0, 1].includes(run.status), `the scan finished: ${run.stderr}`);
    const evidence = await readFile(scan, "utf8");
    assert.deepEqual(leaks(evidence + run.stdout + run.stderr), [], "the scan and its output hold no credential");
    const [first] = JSON.parse(evidence);
    assert.equal(first.role, "interviewer");
    assert.notEqual(first.result, "blocked", "the saved session reached the signed-in page");
  }
  console.log(`Two-role journey (${label}): ${report.result}; ${report.checks.length} checks.`);
} finally {
  await server.close();
  await rm(folder, { recursive: true, force: true });
}
