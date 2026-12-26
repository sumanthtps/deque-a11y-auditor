// The app context: one file you fill in about the app under test, so the auditor knows what each page is
// for, who uses it, the flows that matter, and what to leave alone. Every run reads it:
//   - npm run agent and the MCP session tools hand it to the agent, which plans its steps from it;
//   - auto does not open the pages it says to skip, and no run presses the controls it says to skip;
//   - results.json names each page's purpose, so an agent or a person reading the results knows the page.
// It changes what is visited and pressed and what the agent is told. It never changes a verdict: the
// scripted checks decide those as before.
//
// The file is a11y-context.json in the folder you run from, or the file A11Y_CONTEXT names.
// a11y-context.example.json shows every field.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const words = z.string().min(1).max(500);

export const appContextSchema = z.strictObject({
  $schema: z.string().optional(),
  app: z.string().min(1).max(120).describe("The app's name."),
  about: words.optional().describe("What the app does, in a sentence or two."),
  users: words.optional().describe("Who uses it, including how screen reader users rely on it."),
  roles: z.record(z.string().min(1).max(40), words).optional().describe("Each role and what it does in the app, such as interviewer and candidate."),
  pages: z.array(z.strictObject({
    path: z.string().min(1).max(300).describe("The page's path, with * for any part: /work/interviews/*. The first entry that matches is used."),
    name: z.string().min(1).max(120).optional(),
    purpose: words.describe("What the page is for."),
    tasks: z.array(words).max(20).optional().describe("What a user must be able to do here, such as \"filter interviews by status\"."),
    expect: z.array(words).max(20).optional().describe("What a screen reader user must hear or reach, such as \"the score is read after the candidate name\"."),
    role: z.string().min(1).max(40).optional(),
  })).max(200).optional(),
  flows: z.array(z.strictObject({
    name: z.string().min(1).max(120),
    role: z.string().min(1).max(40).optional(),
    start: z.string().min(1).max(300).optional().describe("The path the flow starts on."),
    steps: z.array(words).min(1).max(30),
  })).max(50).optional(),
  skip: z.strictObject({
    pages: z.array(z.string().min(1).max(300)).max(100).optional().describe("Paths never opened, with * for any part, such as /work/settings/billing*."),
    controls: z.array(z.string().min(1).max(80)).max(100).optional().describe("Words in a control's name that mean it is never pressed, such as \"End interview\"."),
  }).optional(),
  terms: z.record(z.string().min(1).max(60), z.string().min(1).max(300)).optional().describe("The app's own words and what they mean, such as Pad: the shared code editor."),
  notes: z.array(words).max(30).optional().describe("Anything else the auditor and the agent should know."),
});

export type AppContext = z.infer<typeof appContextSchema>;
export type PageContext = NonNullable<AppContext["pages"]>[number];

export const contextFile = (env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()) => resolve(cwd, env.A11Y_CONTEXT || "a11y-context.json");

let cached: { file: string; context: AppContext | null } | null = null;

// The app context, or null when there is none. A file that does not match the format stops the run with the
// reason, because a skip list that was silently ignored could let a run press what you meant to protect.
export function loadAppContext({ env = process.env, cwd = process.cwd(), fresh = false }: { env?: NodeJS.ProcessEnv; cwd?: string; fresh?: boolean } = {}) {
  const file = contextFile(env, cwd);
  if (!fresh && cached?.file === file) return cached.context;
  let context: AppContext | null = null;
  if (existsSync(file)) {
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      throw new Error(`The app context ${file} is not valid JSON: ${(error as Error).message}`);
    }
    const parsed = appContextSchema.safeParse(json);
    if (!parsed.success) throw new Error(`The app context ${file} does not match the format in a11y-context.example.json: ${parsed.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".") || "file"}: ${issue.message}`).join("; ")}`);
    context = parsed.data;
  } else if (env.A11Y_CONTEXT) {
    throw new Error(`A11Y_CONTEXT names ${file}, which does not exist.`);
  }
  cached = { file, context };
  return context;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A path pattern with * as a regular expression on the whole path (and query, when the pattern has one).
export function pathPattern(pattern: string) {
  return new RegExp(`^${pattern.split("*").map(escape).join(".*")}$`, "i");
}

const pathOf = (address: string) => {
  try {
    const url = new URL(address, "http://context.invalid");
    return { path: url.pathname.replace(/(.)\/+$/, "$1"), full: url.pathname.replace(/(.)\/+$/, "$1") + url.search };
  } catch {
    return { path: address, full: address };
  }
};

const matches = (pattern: string, address: string) => {
  const { path, full } = pathOf(address);
  const test = pathPattern(pattern.replace(/(.)\/+$/, "$1"));
  return test.test(pattern.includes("?") ? full : path);
};

// What the context says about one page: the first pages entry whose path matches.
export function pageContext(address: string, context: AppContext | null = loadAppContext()): PageContext | null {
  return context?.pages?.find((page) => matches(page.path, address)) ?? null;
}

// Whether the context says never to open this page.
export function skippedPage(address: string, context: AppContext | null = loadAppContext()) {
  return context?.skip?.pages?.find((pattern) => matches(pattern, address)) ?? null;
}

// A pattern for the controls the context says never to press, to add to the auditor's own list, or null.
export function skippedControls(context: AppContext | null = loadAppContext()) {
  const list = context?.skip?.controls?.map((name) => escape(name.trim())).filter(Boolean) ?? [];
  return list.length ? `(?:${list.join("|")})` : null;
}

// The auditor's never-press words with the context's added.
export function neverPress(base: string, context: AppContext | null = loadAppContext()) {
  const extra = skippedControls(context);
  return extra ? `(?:${base}|${extra})` : base;
}

// What an agent is told: the app, the roles, this page, the flows that start here, what to skip, and the terms.
export function contextForAgent(address: string, context: AppContext | null = loadAppContext()) {
  if (!context) return null;
  const page = pageContext(address, context);
  const { path } = pathOf(address);
  return {
    app: context.app,
    ...(context.about ? { about: context.about } : {}),
    ...(context.users ? { users: context.users } : {}),
    ...(context.roles ? { roles: context.roles } : {}),
    ...(page ? { page } : {}),
    flows: (context.flows ?? []).filter((flow) => !flow.start || matches(flow.start, path)),
    ...(context.skip ? { skip: context.skip } : {}),
    ...(context.terms ? { terms: context.terms } : {}),
    ...(context.notes ? { notes: context.notes } : {}),
  };
}

// The same, as lines for a model's instructions.
export function contextLines(address: string, context: AppContext | null = loadAppContext()) {
  const told = contextForAgent(address, context);
  if (!told) return [];
  const lines = [`About the app (from the app context file, written by the team): ${told.app}.${told.about ? ` ${told.about}` : ""}`];
  if (told.users) lines.push(`Users: ${told.users}`);
  if (told.roles) lines.push(`Roles: ${Object.entries(told.roles).map(([name, does]) => `${name}: ${does}`).join("; ")}`);
  if (told.page) {
    lines.push(`This page${told.page.name ? ` (${told.page.name})` : ""} is for: ${told.page.purpose}`);
    if (told.page.tasks?.length) lines.push(`A user must be able to: ${told.page.tasks.join("; ")}. Try each of these with the keyboard and the screen reader.`);
    if (told.page.expect?.length) lines.push(`A screen reader user must: ${told.page.expect.join("; ")}. Check each and note_finding when one does not hold.`);
  }
  for (const flow of told.flows) lines.push(`Flow "${flow.name}"${flow.role ? ` (${flow.role})` : ""}: ${flow.steps.join(" then ")}.`);
  if (told.skip?.controls?.length) lines.push(`Never press: ${told.skip.controls.join(", ")}.`);
  if (told.terms) lines.push(`The app's words: ${Object.entries(told.terms).map(([term, means]) => `${term} = ${means}`).join("; ")}.`);
  for (const note of told.notes ?? []) lines.push(`Note: ${note}`);
  return lines;
}
