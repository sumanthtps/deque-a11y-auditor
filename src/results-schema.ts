#!/usr/bin/env node
// Writes the JSON Schemas in docs/ from the zod schemas: results.schema.json (results.ts) and
// app-context.schema.json (app-context.ts). A test fails when either file is out of date.
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { writeJson } from "./files.ts";
import { appContextSchema } from "./app-context.ts";
import { resultsJsonSchema } from "./results.ts";

export const schemaFile = fileURLToPath(new URL("../docs/results.schema.json", import.meta.url));
export const contextSchemaFile = fileURLToPath(new URL("../docs/app-context.schema.json", import.meta.url));

export function appContextJsonSchema() {
  return {
    $id: "https://github.com/sumanthtps/deque-a11y-auditor/blob/main/docs/app-context.schema.json",
    title: "deque-a11y-auditor app context",
    description: "What the team tells the auditor about the app under test. Saved as a11y-context.json.",
    ...z.toJSONSchema(appContextSchema, { target: "draft-2020-12" }),
  };
}

if (import.meta.main) {
  await writeJson(schemaFile, resultsJsonSchema());
  await writeJson(contextSchemaFile, appContextJsonSchema());
  console.log(`${schemaFile}\n${contextSchemaFile}`);
}
