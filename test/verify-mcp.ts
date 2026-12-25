// End-to-end check of the MCP server as an assistant uses it: start it with the CLI over stdio,
// audit the bundled page with its planted bug, read the findings back, run a test case, compare two runs,
// and sign in as the interviewer and the candidate on the practice HackerRank pages, with credentials that
// come only from the server's environment and never reach an answer or a saved file.
// With --native it also runs the test case with this computer's screen reader (VoiceOver or NVDA).
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { serveFolder } from "../src/aria-at.ts";
import { textOf } from "./helpers.ts";

const native = process.argv.includes("--native");
const root = await mkdtemp(join(process.cwd(), ".mcp-test-"));
const auth = await mkdtemp(join(process.cwd(), ".mcp-auth-"));
const server = await serveFolder(fileURLToPath(new URL("../fixtures/", import.meta.url)));
// Practice values only: they must never appear in a tool's answer or in a saved file.
const secrets = {
  HR_INTERVIEWER_EMAIL: "mcp.practice.interviewer@example.com",
  HR_INTERVIEWER_PASSWORD: "mcp-practice-password-not-real",
  HR_CANDIDATE_NAME: "Mcp Practice Candidate",
  HR_CANDIDATE_EMAIL: "mcp.practice.candidate@example.com",
};
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL("../src/cli.ts", import.meta.url)), "mcp"],
  env: {
    ...process.env, A11Y_MCP_RESULTS: root, A11Y_MCP_ALLOW_LOCAL: "1", A11Y_MCP_TIMEOUT_MS: "900000",
    ...secrets, BASE_URL: new URL("hackerrank-practice/", server.url).href, HR_LOGIN_URL: "login.html", HR_INTERVIEWER_SESSION: join(auth, "interviewer.json"),
  },
  stderr: "inherit",
});
const leaks = (text: string) => Object.entries(secrets).filter(([, value]) => text.includes(value)).map(([name]) => name);
// The fields these checks read, across the tools' answers.
interface ToolAnswer {
  exitCode: number;
  log: string;
  evidence: string;
  folder: string;
  report: string;
  meaning: string;
  checkpoint: string;
  counts: Record<string, number>;
  topFindings: { id: string }[];
  findings: { id: string; selector: string; fix?: { after?: string } }[];
  pages: { result: string }[];
  interviewer: { ready: boolean };
  candidate: { ready: boolean };
  runs: unknown[];
}
const answers: string[] = [];
const client = new Client({ name: "verify-mcp", version: "1.0.0" });
const call = async (name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 900_000 });
  const body = textOf(result);
  answers.push(body);
  assert.notEqual(result.isError, true, `${name} failed: ${body}`);
  return JSON.parse(body) as ToolAnswer;
};

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 22);

  const page = await call("audit_page", { url: new URL("candidates.html?fault=axe", server.url).href, max_tabs: 40 });
  assert.equal(page.exitCode, 1, "the planted unnamed button makes the scan fail");
  assert.ok(page.counts.fail >= 1);
  assert.ok(page.topFindings.some(({ id }) => id === "button-name"), "the unnamed button is among the top findings");
  const listed = await call("list_findings", { report: page.evidence, results: ["fail"] });
  const button = listed.findings.find(({ id }) => id === "button-name")!;
  assert.match(button.selector, /unnamed-action/);
  assert.ok(button.fix?.after, "the finding comes with a suggested fix");
  const why = await call("explain_rule", { rule: "button-name" });
  assert.equal(why.checkpoint, "4.1.2.a");

  const clean = await call("run_test_case", { case_file: "cases/candidates.json", reader: "browser-only", url: new URL("candidates.html", server.url).href });
  assert.equal(clean.exitCode, 0, `the bundled case passes browser-only: ${clean.log}`);
  const broken = await call("run_test_case", { case_file: "cases/candidates.json", reader: "browser-only", url: new URL("candidates.html?fault=focus", server.url).href });
  assert.equal(broken.exitCode, 1, `focus moved away from the step's target, so the case fails: ${broken.log}`);

  const virtual = await call("run_test_case", { case_file: "cases/candidates.json", reader: "virtual", url: new URL("candidates.html", server.url).href });
  assert.notEqual(virtual.exitCode, 2, `the virtual reader run finishes: ${virtual.log}`);

  if (native) {
    const reader = ({ darwin: "voiceover", win32: "nvda" } as Partial<Record<NodeJS.Platform, string>>)[process.platform];
    assert.ok(reader, "--native needs macOS or Windows");
    const heard = await call("run_test_case", { case_file: "cases/candidates.json", reader, url: new URL("candidates.html", server.url).href });
    assert.notEqual(heard.exitCode, 2, `the ${reader} run finishes: ${heard.log}`);
    console.log(`${reader} through MCP: ${heard.pages.map(({ result }) => result).join(", ")}`);
  }

  // Compare the clean run with the one where focus went astray: the focus problem is new, then fixed.
  const compared = await call("compare_runs", { baseline: clean.evidence, current: broken.evidence });
  assert.ok(compared.counts.new >= 1, `the broken run has new findings: ${compared.meaning}`);
  assert.match(compared.report, /compare\.html$/);
  const reversed = await call("compare_runs", { baseline: broken.folder, current: clean.folder });
  assert.equal(reversed.counts.fixed, compared.counts.new, "what was new one way is fixed the other");

  // Sign in through MCP, from the server's environment variables only.
  const status = await call("sign_in_status", {});
  assert.equal(status.interviewer.ready, true);
  assert.equal(status.candidate.ready, true);
  const interviewer = await call("audit_page", { url: "dashboard.html", role: "interviewer", landing_ready: "#start-interview", max_tabs: 20 });
  assert.notEqual(interviewer.exitCode, 2, `the signed-in interviewer page was audited: ${interviewer.log}`);
  assert.notEqual(interviewer.pages[0].result, "blocked");
  assert.ok((await stat(join(auth, "interviewer.json"))).isFile(), "the interviewer session was saved");
  assert.deepEqual(leaks(await readFile(join(auth, "interviewer.json"), "utf8")), [], "the session holds no credential");
  const candidate = await call("audit_page", { url: "candidate.html?interview=demo-123", role: "candidate", landing_ready: "#raise-hand", max_tabs: 20 });
  assert.notEqual(candidate.exitCode, 2, `the candidate's room was audited after entering the name and email: ${candidate.log}`);
  const journey = await call("run_test_case", { case_file: "cases/practice-two-roles.json", reader: "browser-only" });
  assert.notEqual(journey.exitCode, 2, `the two-role journey ran through MCP: ${journey.log}`);
  const refused = await client.callTool({ name: "audit_page", arguments: { url: "dashboard.html", role: "interviewer" } });
  assert.equal(refused.isError, true, "a signed-in audit needs landing_ready");

  // No credential in any answer, or in any file the runs saved.
  assert.deepEqual(leaks(answers.join("\n")), [], "no answer holds a credential");
  const files = async (folder: string): Promise<string[]> => (await Promise.all((await readdir(folder, { withFileTypes: true })).map((entry) => (entry.isDirectory() ? files(join(folder, entry.name)) : [join(folder, entry.name)])))).flat();
  for (const file of await files(root)) {
    if (/\.(json|html|txt|md)$/i.test(file)) assert.deepEqual(leaks(await readFile(file, "utf8")), [], `${file} holds no credential`);
  }

  const runs = await call("list_runs", {});
  assert.ok(runs.runs.length >= (native ? 10 : 9));
  console.log(`Verified the MCP server: ${tools.length} tools, a page audit that found the planted bug, findings with a fix, test cases that pass and fail as they should, a run comparison, and sign-in as both roles with no credential in any answer or file${native ? ", and a native screen reader run" : ""}.`);
} finally {
  await client.close().catch(() => {});
  await server.close();
  await rm(root, { recursive: true, force: true });
  await rm(auth, { recursive: true, force: true });
}
