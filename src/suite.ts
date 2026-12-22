import "./env.ts";
import { randomUUID } from "node:crypto";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { messageOf, readJson, writeJson } from "./files.ts";
import { writeHtmlReport } from "./reporting.ts";
import { writeViolations } from "./violations.ts";
import { createAuditSession, runAudit } from "./audit.ts";
import { inShard } from "./shard.ts";
import { appendHistory } from "./history.ts";
import type { Run } from "./types.ts";

const text = z.string().trim().min(1);
const suiteSchema = z.strictObject({
  name: text,
  cases: z.array(z.strictObject({
    id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    role: text,
    plan: text,
    url: text.optional(),
    ready: text.optional(),
    storageState: text.optional(),
    // Signs the case's role (interviewer or candidate) in from environment variables before it runs.
    signIn: z.boolean().optional(),
    shareUrl: text.optional(),
    artifactBaseUrl: text.optional(),
  })).min(1),
}).refine(({ cases }) => new Set(cases.map(({ id }) => id)).size === cases.length, "Case IDs must be unique.");

try {
  const { values } = parseArgs({
    options: {
      config: { type: "string", default: fileURLToPath(new URL("../cases/suite.json", import.meta.url)) },
      output: { type: "string", default: "results/suite" },
      role: { type: "string" },
      "browser-only": { type: "boolean" },
      "mac-driver": { type: "string" },
      browser: { type: "string" },
      "focus-ms": { type: "string" },
      "settle-ms": { type: "string" },
      "speech-ms": { type: "string" },
      "status-ms": { type: "string" },
      "ready-ms": { type: "string" },
      "quiet-ms": { type: "string" },
      "private-evidence": { type: "boolean" },
      "keep-cookies": { type: "boolean" },
      "deny-permissions": { type: "boolean" },
      shard: { type: "string" },
      reader: { type: "string" },
      baselines: { type: "string" },
      history: { type: "string" },
      "redact-screenshots": { type: "boolean" },
      "update-baseline": { type: "boolean" },
      cases: { type: "string" },
      video: { type: "string" },
      "video-size": { type: "string" },
    },
  });
  const configPath = resolve(values.config);
  const relativeToConfig = (path: string) => resolve(dirname(configPath), path);
  const suite = suiteSchema.parse(await readJson(configPath));
  const wanted = values.cases && values.cases !== "all" ? new Set(values.cases.split(",").map((id) => id.trim()).filter(Boolean)) : null;
  const unknown = wanted ? [...wanted].filter((id) => !suite.cases.some((entry) => entry.id === id)) : [];
  if (unknown.length) throw new Error(`No suite case is called ${unknown.map((id) => `"${id}"`).join(", ")}.`);
  const matching = suite.cases.filter(({ role, id }) => (!values.role || role === values.role) && (!wanted || wanted.has(id)));
  if (!matching.length) throw new Error(`No cases matched${values.role ? ` role "${values.role}"` : ""}${wanted ? " the --cases list" : ""}.`);
  const selected = inShard(matching, values.shard);
  // More machines than cases leaves some shards with nothing to do, which is fine.
  if (selected.length === 0) {
    console.log("No cases for this shard.");
    process.exit(0);
  }

  const entries = [];
  const statuses = [];
  const runDirectory = join(resolve(values.output), "runs", randomUUID());
  const session = createAuditSession({ browserOnly: values["browser-only"], macDriver: values["mac-driver"], browserName: values.browser, readerKind: values.reader ?? "native" });
  try {
    for (const entry of selected) {
      const source = join(runDirectory, `${entry.id}.json`);
      let run: Run;
      try {
        const audit = await runAudit({
          ...values, case: relativeToConfig(entry.plan), role: entry.role, report: source,
          url: entry.url, ready: entry.ready,
          "storage-state": entry.storageState && relativeToConfig(entry.storageState),
          "sign-in": entry.signIn,
          "share-url": entry.shareUrl, "artifact-base-url": entry.artifactBaseUrl,
          "mac-driver": values["mac-driver"], "browser-only": values["browser-only"],
          baseline: values.baselines && join(values.baselines, `${entry.id}.json`), "update-baseline": values["update-baseline"],
        }, session);
        statuses.push(audit.code);
        run = audit.report;
      } catch (error) {
        // A run that could not start: only what the report needs to show it as an error.
        run = { case: entry.id, role: entry.role, result: "runner-error", errors: [messageOf(error)] } as unknown as Run;
        statuses.push(2);
        await writeJson(source, run);
      }
      entries.push({ source, run });
    }
  } finally {
    await session.close().catch((error) => {
      statuses.push(2);
      console.error(`Session cleanup failed: ${error.message}`);
    });
  }
  const result = entries.some(({ run }) => run.result === "runner-error") || statuses.length > entries.length
    ? "runner-error" : statuses.includes(1) ? "fail" : statuses.includes(2) ? "incomplete"
    : values["browser-only"] ? "browser-only" : "pass";
  const summaryPath = await writeJson(join(values.output, "suite.json"), {
    name: suite.name,
    result,
    runs: entries.map(({ source, run }) => ({
      case: run.case, role: run.role, reader: run.screenReader, result: run.result, evidence: relative(resolve(values.output), source).split(sep).join("/"),
    })),
  });
  const htmlPath = join(values.output, "index.html");
  const workbook = await writeViolations(join(values.output, "violations.xlsx"), entries);
  const history = values.history ? await appendHistory(resolve(values.history), entries.map(({ run }) => run)) : [];
  await writeHtmlReport(htmlPath, entries, suite.name, { workbook, history, redact: values["redact-screenshots"] });
  console.log(`Suite ${result}. Open ${resolve(htmlPath)}. Evidence index ${summaryPath}.`);
  process.exitCode = ["runner-error", "incomplete"].includes(result) ? 2 : result === "fail" ? 1 : 0;
} catch (error) {
  console.error(messageOf(error));
  process.exitCode = 2;
}
