import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { commands, doctor, run, settingProblems, usage, version } from "../src/cli.ts";
import { checkUrl, createServer, exclusive, explain, findingsOf, hideSecrets, insideFolder, missingFor, privateHost, runFolder, runScript, settings, signInStatus, summaryOf } from "../src/mcp-server.ts";
import { asRun, asRuns, fakeChild, fakeSpawn, textOf } from "./helpers.ts";
import type { SpawnCall } from "./helpers.ts";
import type { Run } from "../src/types.ts";

const src = (file: string) => fileURLToPath(new URL(`../src/${file}`, import.meta.url));

test("every CLI command points at a script that exists", () => {
  for (const [name, { script }] of Object.entries(commands)) assert.ok(existsSync(src(`${script}.ts`)), `${name} -> ${script}`);
});

test("usage lists every command and the version", () => {
  const text = usage();
  assert.match(text, new RegExp(`deque-a11y-auditor ${version().replaceAll(".", "\\.")}`));
  for (const name of [...Object.keys(commands), "doctor"]) assert.match(text, new RegExp(`\\n  ${name} `));
});

test("doctor flags an old Node and reports the platform's reader", async () => {
  const old = await doctor({ node: "20.1.0", platform: "linux", env: {} });
  assert.equal(old.ok, false);
  assert.match(old.lines[0], /^missing: Node 20\.1\.0 \(needs 24\.2 or later\)/);
  assert.ok(old.lines.some((line) => /no screen reader on this system/.test(line)));
  assert.ok(old.lines.some((line) => /AI checks off/.test(line)));
  assert.equal((await doctor({ node: "24.1.0", platform: "linux", env: {} })).ok, false);
  assert.match((await doctor({ node: "24.2.0", platform: "linux", env: {} })).lines[0], /^ok: Node 24\.2\.0$/);
  const mac = await doctor({ node: "24.2.0", platform: "darwin", env: {} });
  assert.ok(mac.lines.some((line) => /Allow VoiceOver to be controlled with AppleScript/.test(line)));
  assert.ok(mac.lines.some((line) => /^(ok|info): .*WebKit for Playwright/.test(line)), "a Mac hears about WebKit, as a note when it is missing");
  assert.ok(!(await doctor({ node: "24.2.0", platform: "linux", env: {} })).lines.some((line) => /WebKit/.test(line)));
  const windows = await doctor({ node: "24.2.0", platform: "win32", env: {} });
  assert.ok(windows.lines.some((line) => /npx --package @guidepup\/setup guidepup setup, then npx --package @guidepup\/setup guidepup install nvda/.test(line)));
});

test("doctor tests the screen reader setup, the .env settings, and, when asked, the sign-in", async () => {
  const mac = await doctor({ node: "24.2.0", platform: "darwin", env: {}, scriptable: async () => true });
  assert.ok(mac.lines.some((line) => /^ok: VoiceOver can be controlled with AppleScript/.test(line)));
  const macOff = await doctor({ node: "24.2.0", platform: "darwin", env: {}, scriptable: async () => false });
  assert.ok(macOff.lines.some((line) => /^needed for VoiceOver audits: .*Allow VoiceOver to be controlled with AppleScript/.test(line)));
  assert.equal(macOff.ok, (await doctor({ node: "24.2.0", platform: "darwin", env: {}, scriptable: async () => true })).ok, "A missing reader setup does not fail doctor, since browser-only runs still work");
  assert.ok((await doctor({ node: "24.2.0", platform: "win32", env: {}, nvda: () => true })).lines.some((line) => /^ok: NVDA is installed/.test(line)));
  const env = { HR_INTERVIEWER_EMAIL: "a@example.com", HR_INTERVIEWER_PASSWORD: "x", BASE_URL: "https://staging.example.com" };
  assert.ok((await doctor({ node: "24.2.0", platform: "linux", env })).lines.some((line) => /^info: run doctor --sign-in/.test(line)));
  const failed = await doctor({ node: "24.2.0", platform: "linux", env, signIn: async () => { throw new Error("The password field did not appear."); } });
  assert.equal(failed.ok, false);
  assert.ok(failed.lines.some((line) => /^missing: the interviewer sign-in did not work: The password field did not appear\./.test(line)));
  assert.ok((await doctor({ node: "24.2.0", platform: "linux", env, signIn: async () => ({}) })).lines.some((line) => /^ok: signed in as the interviewer/.test(line)));
  assert.ok(!failed.lines.join(" ").includes("a@example.com"), "No .env value is printed");
});

test("doctor names .env settings that do not work together", () => {
  assert.deepEqual(settingProblems({ BASE_URL: "https://staging.example.com", A11Y_TEST_SITE: "staging.example.com" }), []);
  assert.match(settingProblems({ BASE_URL: "https://staging.example.com", HR_INTERVIEWER_EMAIL: "a@example.com" }).join(" "), /HR_INTERVIEWER_PASSWORD is not set/);
  assert.match(settingProblems({ BASE_URL: "https://staging.example.com", HR_INTERVIEWER_EMAIL: "a", HR_INTERVIEWER_PASSWORD: "b" }).join(" "), /A11Y_TEST_SITE is not set/);
  assert.match(settingProblems({ BASE_URL: "https://staging.example.com", A11Y_TEST_SITE: "https://staging.example.com/" }).join(" "), /not the BASE_URL host \(staging\.example\.com\)/);
  assert.match(settingProblems({ BASE_URL: "staging.example.com" }).join(" "), /not a full address/);
  assert.match(settingProblems({}).join(" "), /BASE_URL and A11Y_PAGE are not set/);
  assert.match(settingProblems({ A11Y_PAGE: "https://a.example", A11Y_ROLE: "admin" }).join(" "), /A11Y_ROLE must be/);
});

test("run passes the arguments through and returns the child's exit code", async () => {
  const calls: SpawnCall[] = [];
  const fake = fakeSpawn((call) => {
    calls.push(call);
    const child = fakeChild();
    setImmediate(() => child.emit("exit", 1, null));
    return child;
  });
  let exited: number | null = null;
  const code = await run("discover", ["--url", "https://example.com", "--max-tabs", "5"], { spawnFn: fake, exit: (value) => { exited = value; } });
  assert.equal(code, 1);
  assert.equal(exited, 1);
  assert.equal(calls[0].command, process.execPath);
  assert.deepEqual(calls[0].args, [src("discover.ts"), "--url", "https://example.com", "--max-tabs", "5"]);
  assert.equal(calls[0].options.stdio, "inherit");
});

test("run reports a killed child as a run that could not finish", async () => {
  const fake = fakeSpawn(() => {
    const child = fakeChild();
    setImmediate(() => child.emit("exit", null, "SIGTERM"));
    return child;
  });
  assert.equal(await run("audit", [], { spawnFn: fake, exit: () => {} }), 2);
});

test("settings read the environment and refuse a silly timeout", () => {
  const where = { home: resolve("/home/me"), temp: resolve("/tmp") };
  const values = settings({ A11Y_MCP_RESULTS: "out", A11Y_MCP_TIMEOUT_MS: "60000", A11Y_MCP_ALLOW_LOCAL: "1" }, resolve("/work"), where);
  assert.deepEqual(values, { root: resolve("/work/out"), workspace: resolve("/work"), timeoutMs: 60000, allowLocal: true });
  assert.equal(settings({}, resolve("/work"), where).root, join(resolve("/work"), "results", "mcp"));
  assert.equal(settings({}, resolve("/work"), where).allowLocal, false);
  assert.throws(() => settings({ A11Y_MCP_TIMEOUT_MS: "5" }, resolve("/work"), where), /A11Y_MCP_TIMEOUT_MS/);
  assert.throws(() => settings({ A11Y_MCP_TIMEOUT_MS: "abc" }, resolve("/work"), where), /A11Y_MCP_TIMEOUT_MS/);
});

test("a server started from the root or home folder gets no working folder", () => {
  const where = { home: resolve("/home/me"), temp: resolve("/tmp") };
  for (const start of [resolve("/"), resolve("/home/me")]) {
    const values = settings({}, start, where);
    assert.equal(values.workspace, null);
    assert.equal(values.root, join(resolve("/tmp"), "deque-a11y-auditor-mcp"));
  }
  assert.equal(settings({ A11Y_MCP_WORKSPACE: resolve("/code/site") }, resolve("/"), where).workspace, resolve("/code/site"));
  assert.throws(() => settings({ A11Y_MCP_WORKSPACE: resolve("/home/me") }, resolve("/"), where), /project folder/);
});

test("checkUrl keeps local and private addresses out unless allowed", () => {
  assert.equal(checkUrl("https://example.com/a").host, "example.com");
  for (const address of ["http://localhost:3000", "http://127.0.0.1/", "http://10.1.2.3", "http://192.168.0.9", "http://172.20.0.1", "http://169.254.169.254/latest", "http://[::1]/", "http://app.local/", "http://0.0.0.0/", "http://[fd12::1]/"]) {
    assert.throws(() => checkUrl(address), /local or private address/, address);
    assert.ok(checkUrl(address, { allowLocal: true }));
  }
  assert.equal(checkUrl("http://172.32.0.1/").hostname, "172.32.0.1");
  assert.throws(() => checkUrl("file:///etc/passwd", { allowLocal: true }), /HTTP or HTTPS/);
  assert.throws(() => checkUrl("https://user:pw@example.com"), /credentials/);
  assert.equal(checkUrl("/work/dashboard", { env: { BASE_URL: "https://www.hackerrank.com" } }).href, "https://www.hackerrank.com/work/dashboard");
  assert.throws(() => checkUrl("/work/dashboard", { env: {} }), /BASE_URL/);
  assert.throws(() => checkUrl("dashboard.html", { env: { BASE_URL: "http://127.0.0.1:8731/practice" } }), /local or private address/);
});

test("sign-in settings are reported by name, never by value", () => {
  const env = { BASE_URL: "https://www.hackerrank.com", HR_INTERVIEWER_EMAIL: "someone@example.com", HR_CANDIDATE_NAME: "Test Person" };
  assert.deepEqual(missingFor("interviewer", env), ["HR_INTERVIEWER_PASSWORD"]);
  assert.deepEqual(missingFor("candidate", env), ["HR_CANDIDATE_EMAIL"]);
  const status = signInStatus(env, tmpdir());
  assert.equal(status.baseUrl, "https://www.hackerrank.com");
  assert.equal(status.loginUrl, "/work/login");
  assert.equal(status.interviewer.ready, false);
  assert.deepEqual(status.interviewer.set, { HR_INTERVIEWER_EMAIL: true, HR_INTERVIEWER_PASSWORD: false });
  assert.deepEqual(status.candidate.set, { HR_CANDIDATE_NAME: true, HR_CANDIDATE_EMAIL: false, CANDIDATE_URL: false });
  assert.equal(status.interviewer.savedSession, null);
  const shown = JSON.stringify(status);
  assert.ok(!shown.includes("someone@example.com") && !shown.includes("Test Person"), "no value is shown");
  assert.equal(signInStatus({ ...env, HR_INTERVIEWER_PASSWORD: "x-secret" }, tmpdir()).interviewer.ready, true);
  assert.equal(signInStatus({ HR_INTERVIEWER_EMAIL: "a@b.c", HR_INTERVIEWER_PASSWORD: "x-secret" }, tmpdir()).interviewer.ready, false, "without BASE_URL the sign-in page has no address");
});

test("hideSecrets replaces any credential value that reaches the output", () => {
  const env = { HR_INTERVIEWER_PASSWORD: "hunter2-secret", HR_CANDIDATE_EMAIL: "cand@example.com", HR_CANDIDATE_NAME: "ab" };
  assert.equal(hideSecrets("typed hunter2-secret then cand@example.com, ab", env), "typed [HR_INTERVIEWER_PASSWORD] then [HR_CANDIDATE_EMAIL], ab");
  assert.equal(hideSecrets("nothing here", {}), "nothing here");
  assert.equal(hideSecrets(JSON.stringify({ log: 'pa"ss\\word' }), { HR_INTERVIEWER_PASSWORD: 'pa"ss\\word' }), '{"log":"[HR_INTERVIEWER_PASSWORD]"}');
});

test("insideFolder refuses paths that leave the allowed folders, links included", async () => {
  const top = await mkdtemp(join(tmpdir(), "a11y-inside-"));
  try {
    const root = join(top, "results");
    await mkdir(join(root, "a"), { recursive: true });
    await writeFile(join(root, "a", "b.json"), "{}");
    await writeFile(join(top, "secret.json"), "{}");
    await mkdir(join(top, "results-other"));
    await writeFile(join(top, "results-other", "x.json"), "{}");
    assert.match(insideFolder(join(root, "a", "b.json"), [root]), /b\.json$/);
    assert.match(insideFolder("a/b.json", [root], root), /b\.json$/);
    assert.throws(() => insideFolder(join(root, "..", "secret.json"), [root]), /outside/);
    assert.throws(() => insideFolder(join(top, "results-other", "x.json"), [root]), /outside/);
    assert.throws(() => insideFolder(root, [root]), /outside/);
    assert.throws(() => insideFolder(join(root, "missing.json"), [root]), /not found/);
    let linked = true;
    try { await symlink(join(top, "secret.json"), join(root, "link.json")); } catch { linked = false; }
    if (linked) assert.throws(() => insideFolder(join(root, "link.json"), [root]), /outside/);
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});

test("privateHost knows the disguised forms of local addresses", () => {
  const host = (address: string) => new URL(address).hostname;
  for (const address of ["http://[::ffff:127.0.0.1]/", "http://[::ffff:169.254.169.254]/", "http://[::7f00:1]/", "http://[::]/", "http://0.0.0.1/", "http://localhost./",
    "http://foo.localhost./", "http://[fe90::1]/", "http://[febf::1]/", "http://100.64.0.1/", "http://metadata.google.internal/", "http://0x7f.1/", "http://2130706433/", "http://[ff02::1]/", "http://224.0.0.1/"]) {
    assert.equal(privateHost(host(address)), true, address);
  }
  for (const address of ["http://example.com/", "http://8.8.8.8/", "http://[2001:4860::8888]/", "http://172.15.0.1/", "http://100.128.0.1/", "http://[fec0::1]/"]) {
    assert.equal(privateHost(host(address)), false, address);
  }
});

test("runFolder makes a sortable, file-safe name", () => {
  assert.equal(runFolder("/r", "audit-page", new Date("2026-12-20T07:01:02.345Z")), join("/r", "2026-12-20T07-01-02-345Z-audit-page"));
});

test("exclusive runs one task at a time and survives a failure", async () => {
  const order: string[] = [];
  const slow = (name: string, ms: number, fail = false) => () => new Promise((done, reject) => {
    order.push(`start ${name}`);
    setTimeout(() => { order.push(`end ${name}`); fail ? reject(new Error(name)) : done(name); }, ms);
  });
  const results = await Promise.allSettled([exclusive(slow("a", 20, true)), exclusive(slow("b", 5)), exclusive(slow("c", 1))]);
  assert.deepEqual(order, ["start a", "end a", "start b", "end b", "start c", "end c"]);
  assert.equal(results[0].status, "rejected");
  assert.equal((results[2] as PromiseFulfilledResult<string>).value, "c");
});

// A child that ignores every signal it is sent.
const stubborn = fakeChild;

test("runScript kills a child that ignores the stop, and the call still ends", async () => {
  const child = stubborn();
  const started = Date.now();
  const result = await runScript("discover", [], { timeoutMs: 30, graceMs: 30, spawnFn: fakeSpawn(() => child), platform: "linux" });
  assert.equal(result.code, 2);
  assert.match(result.output, /Stopped after/);
  assert.deepEqual(child.signals, ["SIGTERM", "SIGKILL"]);
  assert.ok(Date.now() - started < 5_000);
});

test("runScript stops the child when the assistant cancels, and skips a run cancelled before it starts", async () => {
  const child = stubborn();
  const controller = new AbortController();
  const pending = runScript("discover", [], { timeoutMs: 60_000, graceMs: 20, spawnFn: fakeSpawn(() => child), signal: controller.signal, platform: "linux" });
  controller.abort();
  setImmediate(() => child.emit("close", null, "SIGTERM"));
  const result = await pending;
  assert.equal(result.code, 2);
  assert.match(result.output, /Cancelled by the assistant/);
  let spawned = false;
  const skipped = await runScript("discover", [], { timeoutMs: 60_000, spawnFn: fakeSpawn(() => { spawned = true; return stubborn(); }), signal: AbortSignal.abort() });
  assert.equal(spawned, false);
  assert.equal(skipped.code, 2);
});

test("runScript ends a Windows run with taskkill, which stops the whole process tree", async () => {
  const child = stubborn();
  Object.assign(child, { pid: 4321 });
  const calls: string[][] = [];
  const { stopTree } = await import("../src/mcp-server.ts");
  const record = ((command: string, args: string[]) => { calls.push([command, ...args]); }) as unknown as typeof import("node:child_process").spawnSync;
  stopTree(child, { platform: "win32", run: record });
  assert.deepEqual(calls, [["taskkill", "/pid", "4321", "/T", "/F"]]);
  Object.assign(child, { exitCode: 0 });
  stopTree(child, { platform: "win32", run: record });
  assert.equal(calls.length, 1, "a child that already ended is left alone");
});

test("runScript sends progress while a run goes on", async () => {
  const child = stubborn();
  const ticks: number[] = [];
  const pending = runScript("discover", [], { timeoutMs: 60_000, spawnFn: fakeSpawn(() => child), onTick: (seconds: number) => ticks.push(seconds), tickMs: 10 });
  await new Promise((done) => setTimeout(done, 45));
  child.emit("close", 0, null);
  assert.equal((await pending).code, 0);
  assert.ok(ticks.length >= 2);
});

const sample: Run[] = asRuns([
  { case: "Landing page", result: "fail", errors: [], checkpoints: [{ id: "4.1.2.a", title: "Name, Role, Value", result: "fail" }, { id: "2.4.2.a", title: "Titles", result: "pass" }], checks: [
    { id: "label", result: "fail", selector: "[\"#email\"]", summary: "Fix any of the following", rule: { id: "label", severity: "Critical", help: "Form elements must have labels" }, checkpoint: "4.1.2.a", suggestedFix: { explanation: "Give the field a label.", after: "<label for=\"email\">Email</label>", verified: true }, step: 1 },
    { id: "kb-skip-link", result: "needs-review", reason: "The skip link does not move focus." },
    { id: "keyboard-trace", result: "observed" },
    { id: "region", result: "advisory", summary: "x".repeat(500) },
    { id: "title", result: "pass" },
  ] },
]);

test("findingsOf carries the guided check and its answer", () => {
  const listed = findingsOf(asRuns([{ case: "Page", checks: [{ id: "sr-link-purpose", result: "needs-review", rule: { id: "sr-link-purpose", help: "x" }, guided: { answer: "no", note: "Read more" } }] }]));
  assert.match(listed.findings[0].guided!.question, /where this link goes/);
  assert.equal(listed.findings[0].guided!.answer, "no");
  assert.equal(findingsOf(sample).findings[0].guided, undefined, "a failure needs no question");
});

test("findingsOf lists what needs attention, in report order", () => {
  const all = findingsOf(sample);
  assert.equal(all.total, 3);
  assert.deepEqual(all.findings.map(({ id }) => id), ["label", "kb-skip-link", "region"]);
  assert.deepEqual(all.findings[0].fix, { explanation: "Give the field a label.", after: "<label for=\"email\">Email</label>", verified: true });
  assert.equal(all.findings[0].severity, "Critical");
  assert.equal(all.findings[2].summary!.length, 400);
  assert.equal(findingsOf(sample, { results: ["pass"] }).findings[0].id, "title");
  const one = findingsOf(sample, { limit: 1 });
  assert.equal(one.total, 3);
  assert.equal(one.shown, 1);
  assert.equal(one.findings.length, 1);
  assert.equal(findingsOf(sample[0]).total, 3);
});

test("summaryOf counts results and keeps checkpoints that did not pass", () => {
  const summary = summaryOf(sample);
  assert.deepEqual(summary.counts, { fail: 1, needsReview: 1, advisory: 1, inconclusive: 0, pass: 1 });
  assert.deepEqual(summary.checkpoints, [{ id: "4.1.2.a", title: "Name, Role, Value", result: "fail" }]);
  assert.deepEqual(summary.pages, [{ page: "Landing page", result: "fail", errors: [] }]);
});

test("explain knows the auditor's own rules and axe-core's", async () => {
  const own = (await explain("kb-skip-link"))!;
  assert.equal(own.source, "auditor rule");
  assert.equal(own.checkpoint, "2.4.1.a");
  assert.ok(own.fix!.length > 0 && own.verify!.length > 0);
  assert.match(own.understanding!, /^https:\/\/www\.w3\.org\/WAI\/WCAG22\/Understanding\//);
  const axe = (await explain("label"))!;
  assert.equal(axe.source, "axe-core rule");
  assert.equal(axe.checkpoint, "4.1.2.a");
  assert.match(axe.moreInfo!, /dequeuniversity\.com/);
  assert.equal(await explain("no-such-rule"), null);
});

async function connected(options: Parameters<typeof createServer>[0]) {
  const server = createServer(options);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

test("the MCP server lists its tools with schemas", async () => {
  const { client, close } = await connected({ root: join(tmpdir(), "a11y-mcp-none"), workspace: process.cwd(), timeoutMs: 60_000, allowLocal: false });
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(({ name }) => name).sort(), ["activate_control", "audit_page", "compare_runs", "end_session", "explain_rule", "focus_control", "get_app_context", "get_results", "list_controls", "list_findings",
      "list_links", "list_runs", "listen", "note_finding", "press_key", "read_page", "reading_order", "reset_page", "run_test_case", "scan_page", "screenshot", "selftest", "sign_in_status", "start_session", "type_text"]);
    type Schema = Record<string, { enum?: string[] }>;
    const audit = tools.find(({ name }) => name === "audit_page")!;
    assert.deepEqual(audit.inputSchema.required, ["url"]);
    assert.equal(audit.annotations?.readOnlyHint, false, "a run can sign in and submit a form");
    assert.deepEqual((audit.inputSchema.properties as Schema).role.enum, ["interviewer", "candidate"]);
    for (const tool of tools) {
      const names = Object.keys(tool.inputSchema.properties ?? {});
      assert.ok(!names.some((name) => /password|email|secret|token|credential/i.test(name)), `${tool.name} takes no credential`);
    }
    const caseTool = tools.find(({ name }) => name === "run_test_case")!;
    assert.deepEqual((caseTool.inputSchema.properties as Schema).reader.enum, ["browser-only", "virtual", "voiceover", "nvda"]);
  } finally {
    await close();
  }
});

test("the MCP tools answer, and refuse what they should, without a browser", async () => {
  const root = await mkdtemp(join(process.cwd(), ".mcp-test-"));
  const { client, close } = await connected({ root, workspace: process.cwd(), timeoutMs: 60_000, allowLocal: false });
  try {
    const report = join(root, "run", "discovery.json");
    await mkdir(join(root, "run"), { recursive: true });
    await writeFile(report, JSON.stringify(sample));
    const listed = await client.callTool({ name: "list_findings", arguments: { report, results: ["fail"] } });
    assert.equal(listed.isError, undefined);
    assert.equal(JSON.parse(textOf(listed)).findings[0].id, "label");

    const outside = await client.callTool({ name: "list_findings", arguments: { report: resolve("/etc/passwd") } });
    assert.equal(outside.isError, true);
    assert.match(textOf(outside), /outside/);

    const explained = await client.callTool({ name: "explain_rule", arguments: { rule: "label" } });
    assert.equal(JSON.parse(textOf(explained)).checkpoint, "4.1.2.a");
    const unknown = await client.callTool({ name: "explain_rule", arguments: { rule: "nope" } });
    assert.equal(unknown.isError, true);

    const local = await client.callTool({ name: "audit_page", arguments: { url: "http://127.0.0.1:9/" } });
    assert.equal(local.isError, true);
    assert.match(textOf(local), /A11Y_MCP_ALLOW_LOCAL=1/);

    const wrongReader = await client.callTool({ name: "run_test_case", arguments: { case_file: "cases/candidates.json", reader: process.platform === "darwin" ? "nvda" : "voiceover" } });
    assert.equal(wrongReader.isError, true);
    assert.match(textOf(wrongReader), /needs (macOS|Windows)/);

    const missingCase = await client.callTool({ name: "run_test_case", arguments: { case_file: "cases/missing.json" } });
    assert.equal(missingCase.isError, true);

    const runs = await client.callTool({ name: "list_runs", arguments: {} });
    const listedRuns = JSON.parse(textOf(runs));
    assert.equal(listedRuns.runs[0].evidence[0], report);

    // Two saved runs: one finding fixed, one new, one still open.
    const later = structuredClone(sample);
    later[0].checks = later[0].checks.filter(({ id }) => id !== "label");
    later[0].checks.push({ id: "button-name", result: "fail", selector: "[\"#go\"]", rule: { id: "button-name", help: "Buttons must have discernible text" }, checkpoint: "4.1.2.a", step: 9 });
    await mkdir(join(root, "later"), { recursive: true });
    await writeFile(join(root, "later", "discovery.json"), JSON.stringify(later));
    const compared = await client.callTool({ name: "compare_runs", arguments: { baseline: report, current: join(root, "later", "discovery.json") } });
    assert.equal(compared.isError, undefined, textOf(compared));
    const comparison = JSON.parse(textOf(compared));
    assert.deepEqual([comparison.counts.new, comparison.counts.fixed, comparison.counts.open], [1, 1, 2]);
    assert.equal(comparison.new[0].id, "button-name");
    assert.equal(comparison.fixed[0].id, "label");
    assert.match(comparison.meaning, /^1 new, 1 fixed, 2 still open across 1 journey/);
    assert.ok(existsSync(comparison.report) && existsSync(comparison.evidence));
    const away = await client.callTool({ name: "compare_runs", arguments: { baseline: resolve("/etc/hostname"), current: report } });
    assert.equal(away.isError, true);

    const status = await client.callTool({ name: "sign_in_status", arguments: {} });
    assert.ok(JSON.parse(textOf(status)).interviewer.set);

    const noReady = await client.callTool({ name: "audit_page", arguments: { url: "https://example.com", role: "interviewer" } });
    assert.equal(noReady.isError, true);
    assert.match(textOf(noReady), /HR_INTERVIEWER_EMAIL|landing_ready/);
    const twoRoles = await client.callTool({ name: "run_test_case", arguments: { case_file: "cases/practice-two-roles.json", role: "interviewer" } });
    assert.equal(twoRoles.isError, true);
    assert.match(textOf(twoRoles), /roles list/);

    if (!["darwin", "win32"].includes(process.platform)) {
      const order = await client.callTool({ name: "reading_order", arguments: { url: "https://example.com" } });
      assert.equal(order.isError, true);
    }
  } finally {
    await close();
    await rm(root, { recursive: true, force: true });
  }
});

test("without a working folder the server reads no case files", async () => {
  const { client, close } = await connected({ root: join(tmpdir(), "a11y-mcp-none"), workspace: null, timeoutMs: 60_000, allowLocal: false });
  try {
    const refused = await client.callTool({ name: "run_test_case", arguments: { case_file: resolve("cases/candidates.json") } });
    assert.equal(refused.isError, true);
    assert.match(textOf(refused), /no working folder/);
  } finally {
    await close();
  }
});
