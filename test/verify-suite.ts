import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readJson, writeJson } from "../src/files.ts";
import { portOf } from "./helpers.ts";

const root = new URL("../", import.meta.url);
const fixture = await readFile(new URL("fixtures/candidates.html", root), "utf8");
const temporary = await mkdtemp(join(tmpdir(), "deque-role-suite-"));
const roles = ["candidate", "interviewer"];
const received: string[] = [];
const server = createServer((request, response) => {
  const role = request.url?.slice(1) ?? "";
  if (!roles.includes(role) || request.headers.cookie !== `auditRole=${role}`) {
    response.writeHead(403).end("A separate role session is required.");
    return;
  }
  received.push(role);
  response.writeHead(200, { "Content-Type": "text/html" }).end(fixture);
});

try {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const base = `http://127.0.0.1:${portOf(server)}`;
  const cases = [];
  for (const role of roles) {
    const storageState = `${role}.json`;
    await writeJson(join(temporary, storageState), {
      cookies: [{
        name: "auditRole", value: role, domain: "127.0.0.1", path: "/",
        expires: -1, httpOnly: true, secure: false, sameSite: "Lax",
      }],
      origins: [],
    });
    cases.push({
      id: role, role, storageState, url: `${base}/${role}`,
      ready: "#refresh", plan: fileURLToPath(new URL("cases/candidates.json", root)),
    });
  }
  const config = await writeJson(join(temporary, "role-suite.json"), { name: "Role isolation", cases });
  const output = join(temporary, "reports");
  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      fileURLToPath(new URL("src/suite.ts", root)),
      "--config", config, "--output", output, "--browser-only",
    ], { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", resolve);
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(received, roles);
  const report = await readJson<{ runs: { role: string; result: string }[] }>(join(output, "suite.json"));
  assert.deepEqual(report.runs.map(({ role, result }) => [role, result]), roles.map((role) => [role, "browser-only"]));
  console.log("Verified separate authenticated browser sessions and reports for both roles.");
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(temporary, { recursive: true, force: true });
}
