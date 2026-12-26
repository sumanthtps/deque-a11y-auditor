// The AI explorer: the main way the auditor explores a site. An AI model decides what a tester would try next on
// each page (which menus, dialogs, tabs, fields and custom widgets to open, which pages to visit), and this program
// does it in a live screen reader session (agent-session.ts), listens, and runs the scripted checks at every step.
//
// It is built to keep going on real sites:
//   - One session per page, each with its own browser and time limit (A11Y_PAGE_MINUTES), and the evidence saved
//     after every state, so a page that hangs or crashes still leaves its findings and the next page still runs.
//   - The model only chooses. Every choice is checked: a ref that is not on the page, a control that is not safe,
//     or one already tried is dropped. Unsafe controls, data-changing requests and other sites stay blocked in the
//     session whatever the model says.
//   - What a press opens (a dialog, a menu, new controls, another page) is explored, then closed with Escape, a
//     Close button, a second press, or by opening the page again.
//   - A control already tried, on this page or on an earlier one (the same header menu on every page), is not
//     pressed again.
//   - The scripted picks (pickControls in agent.ts) are the second way: they press one of each kind of control the
//     model left untried, and take over on a page when the model does not answer usably. If the model fails three
//     times in a row, the scripted picks carry on alone for the rest of the run.
// Verdicts come from the scripted checks; the model's own notes are saved as needs-review.
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { generateJson } from "./ai-models.ts";
import { nearness, sectionOf } from "./crawl.ts";
import { messageOf, writeJson } from "./files.ts";
import { issueList } from "./issues.ts";
import { writeIssueReport } from "./issue-report.ts";
import { writeHtmlReport } from "./reporting.ts";
import { writeResults } from "./results.ts";
import { writeViolations } from "./violations.ts";
import { SessionClient, sessionTools } from "./agent-tools.ts";
import { pickControls } from "./agent.ts";
import type { AiSetup } from "./ai-models.ts";
import type { Command, Control, StepResult } from "./agent-session.ts";
import type { ReaderKind, SessionToolName } from "./agent-tools.ts";
import type { Check, Run, RunEntry } from "./types.ts";

// What the model answers for one state of a page.
export const planSchema = z.object({
  actions: z.array(z.object({
    do: z.enum(["press", "type", "tab", "read", "scan"]).describe("press a control, type into a field, press Tab to listen, read the page with the reading cursor, or scan it as it is"),
    control: z.string().optional().describe("The control's ref, such as c12, for press and type."),
    text: z.string().max(60).optional().describe("For type: a few sample words, never personal details."),
    times: z.number().int().min(1).max(10).optional().describe("For tab: how many Tab presses."),
    why: z.string().max(200).optional(),
  })).max(8).describe("What to try next, in order."),
  pages: z.array(z.string()).max(6).optional().describe("Refs of links (such as l3) to pages worth testing next, best first: other kinds of page, forms, interactive features."),
  notes: z.array(z.object({
    control: z.string().optional(),
    about: z.string().max(400).describe("Something the screen reader said that would confuse or mislead a blind user, and why."),
  })).max(3).optional(),
  done: z.boolean().optional().describe("true when nothing more in this state is worth trying."),
});
export type Plan = z.infer<typeof planSchema>;

// What the model is shown: short, so a small model on a laptop answers in seconds.
export interface PlanInput {
  page: { url: string; title: string; number: number; of: number };
  state: string;
  controls: Control[];
  tried: string[];
  heard: string[];
  findings: string[];
  links: LinkItem[];
  visited: string[];
  context: string[];
}

export interface LinkItem {
  ref: string;
  url: string;
  text: string;
  region: string;
}

export type Planner = (input: PlanInput) => Promise<Plan>;

export const plannerSystem = [
  "You are an expert accessibility tester exploring a web page with a screen reader, to find the problems blind and keyboard users would meet.",
  "Choose what to try next. A program does it, listens to the screen reader and runs the checks, then asks you again.",
  "Try first what is most likely to reveal problems: controls that open menus, dialogs, tabs, accordions, carousels, tooltips and custom widgets; fields with suggestions or live feedback; check boxes, switches and radio groups. One example of a repeated control (each product card's button) is enough.",
  "Type a few sample words into search and other plain text fields to hear suggestions, counts or errors. Never type a password or personal details; the program refuses unsafe controls and fields anyway.",
  "Pick, from the links, the pages a tester would visit next: other kinds of page, forms, interactive features. Skip pages like the ones already visited.",
  "When the speech you are shown would confuse or mislead a blind user (a control said without its purpose, a state that does not match, a reading order that loses the meaning), add a note. Do not repeat what the findings already list.",
  "Use only refs that are listed. Say done: true when nothing more here is worth trying.",
].join("\n");

// A short line for each control: ref, role, name and states.
const line = (control: Control) => `${control.ref} ${control.role} "${control.name || "(no name)"}"${control.states.length ? ` [${control.states.join(", ")}]` : ""}${control.inDialog ? " (in dialog)" : ""}`;

export function planPrompt(input: PlanInput) {
  return [
    `Page ${input.page.number} of up to ${input.page.of}: ${input.page.url}${input.page.title ? ` "${input.page.title}"` : ""}`,
    `State: ${input.state}`,
    ...(input.context.length ? ["App context:", ...input.context.slice(0, 12)] : []),
    `Controls not tried yet (${input.controls.length}):`,
    ...input.controls.map(line),
    ...(input.tried.length ? ["Tried already:", ...input.tried.slice(-15)] : []),
    ...(input.heard.length ? ["What the screen reader said at recent steps:", ...input.heard.slice(-10)] : []),
    ...(input.findings.length ? ["Findings the checks already made here:", ...input.findings.slice(0, 12)] : []),
    ...(input.links.length ? [`Links to other pages on the site (${input.links.length}):`, ...input.links.map((link) => `${link.ref} ${link.url} "${link.text}" (${link.region})`)] : []),
    ...(input.visited.length ? [`Pages visited or queued: ${input.visited.slice(0, 20).join(", ")}`] : []),
  ].join("\n");
}

// The model, through any provider the other AI checks use: Ollama, an API, or an AI command line tool.
export function aiPlanner(ai: AiSetup, { timeoutMs = 120_000 }: { timeoutMs?: number } = {}): Planner {
  return (input) => generateJson({ model: ai.model, system: plannerSystem, prompt: planPrompt(input), schema: planSchema, maxOutputTokens: 900, timeoutMs });
}

// A ref in what a model wrote, such as "c12" in "c12 button".
const refIn = (value: string | undefined, prefix: "c" | "l") => value?.match(new RegExp(`\\b${prefix}\\d+\\b`))?.[0] ?? null;

// The same control on another page or row: role and name, with numbers left out.
export const controlKey = (control: Pick<Control, "role" | "name">) => `${control.role}|${control.name.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim()}`;

const typable = new Set(["textbox", "searchbox", "combobox"]);
const worth = (control: Control) => control.safe && control.visible && !control.states.includes("disabled");

// Controls the model sees first: those that open or switch something, then fields and widgets, then the rest.
export function rankControls(controls: Control[], most = 60) {
  const score = (control: Control) => {
    if (control.states.some((state) => ["collapsed", "expanded", "has popup"].includes(state))) return 0;
    if (["tab", "switch", "checkbox", "radio", "menuitem", "slider", "spinbutton", "treeitem", "option"].includes(control.role) || typable.has(control.role)) return 1;
    if (control.states.length) return 1;
    if (control.role === "button") return 2;
    return 3;
  };
  return controls.map((control, index) => ({ control, index })).sort((a, b) => score(a.control) - score(b.control) || a.index - b.index).slice(0, most).map(({ control }) => control);
}

export interface Action {
  do: "press" | "type" | "tab" | "read" | "scan";
  control?: Control;
  text?: string;
  times?: number;
  why?: string;
}

// The plan's actions that can be done: refs on the list, each once. A type action needs a text field.
export function validActions(plan: Plan | null, candidates: Control[]) {
  const byRef = new Map(candidates.map((control) => [control.ref, control]));
  const chosen = new Set<string>();
  const actions: Action[] = [];
  for (const action of plan?.actions ?? []) {
    if (action.do === "press" || action.do === "type") {
      const control = byRef.get(refIn(action.control, "c") ?? "");
      if (!control || chosen.has(control.ref)) continue;
      if (action.do === "type" && !typable.has(control.role)) continue;
      chosen.add(control.ref);
      const text = action.do === "type" ? (action.text ?? "").replace(/[^\p{L}\p{N} .,'?!-]/gu, "").trim().slice(0, 60) || "test" : undefined;
      actions.push({ do: action.do, control, ...(text ? { text } : {}), why: action.why });
    } else actions.push({ do: action.do, times: action.times, why: action.why });
  }
  return actions;
}

// The order pages are visited in after the model's picks: content links before menus and footers, pages near the
// start page first, a section of the site not visited yet before one that was.
export function nextPages(links: { url: string; region: string }[], start: string, queued: Set<string>, sections: Set<string>) {
  const rank = (region: string) => ({ main: 0, page: 1, navigation: 2, header: 3, footer: 4 } as Record<string, number>)[region.split(",")[0]] ?? 5;
  return links
    .filter((link) => !link.region.includes("hidden") && !queued.has(link.url))
    .map((link, index) => ({ link, index, near: nearness(start, new URL(link.url, start).href), section: sectionOf(new URL(link.url, start).href) }))
    .sort((a, b) => Number(sections.has(a.section)) - Number(sections.has(b.section)) || rank(a.link.region) - rank(b.link.region) || a.near - b.near || a.index - b.index)
    .map(({ link }) => link.url);
}

export interface SessionLike {
  send<T = unknown>(command: Command, args?: Record<string, unknown>): Promise<T>;
  kill(): void;
  readonly open: boolean;
}

export interface Decision {
  page: number;
  state: string;
  by: "ai" | "scripted picks";
  actions: string[];
  error?: string;
}

export interface PageOutcome {
  number: number;
  url: string;
  folder: string;
  evidence: string | null;
  seconds: number;
  pressed: number;
  byAi: number;
  byPicks: number;
  typed: number;
  opened: number;
  refused: number;
  plans: number;
  planFailures: number;
  error: string | null;
  stoppedEarly: string | null;
}

export interface ExploreOptions {
  url: string;
  reader: ReaderKind;
  folder: string;
  ai?: AiSetup | null;
  planner?: Planner | null;
  pages?: number;
  pageMinutes?: number;
  plansPerPage?: number;
  stepsPerPage?: number;
  role?: string | null;
  ready?: string | null;
  maskedEvidence?: boolean;
  context?: string[];
  log?: (line: string) => void;
  session?: () => SessionLike;
}

interface Shared {
  tried: Set<string>;
  queued: Set<string>;
  addPage: (url: string) => void;
  decisions: Decision[];
  transcript: { at: string; page: number; tool: string; input: Record<string, unknown>; output: string }[];
  errors: string[];
  modelFailures: number;
  aiFailuresInRow: number;
  aiOff: boolean;
  notes: number;
}

type Settings = Required<Pick<ExploreOptions, "pages" | "pageMinutes" | "plansPerPage" | "stepsPerPage">> & ExploreOptions;

const closers = /^(?:close|dismiss|done|back|ok|okay|got it|not now|no thanks|×|✕|x)\b/i;

function brief(value: unknown, size = 1500) {
  const json = JSON.stringify(value) ?? "";
  return json.length > size ? `${json.slice(0, size)}…` : json;
}

// Explores one page in its own session. Errors are caught here: the page is reported with what it reached.
async function explorePage(page: { url: string; number: number }, options: Settings, shared: Shared) {
  const { reader, log = () => {} } = options;
  const begun = Date.now();
  const folder = join(resolve(options.folder), "pages", String(page.number).padStart(2, "0"));
  const outcome: PageOutcome = { number: page.number, url: page.url, folder, evidence: null, seconds: 0, pressed: 0, byAi: 0, byPicks: 0, typed: 0, opened: 0, refused: 0, plans: 0, planFailures: 0, error: null, stoppedEarly: null };
  const deadline = begun + options.pageMinutes * 60_000;
  const late = () => Date.now() > deadline;
  const newSession = options.session ?? (() => new SessionClient({ cwd: process.cwd(), idleMs: (options.pageMinutes + 10) * 60_000 }));
  let client = newSession();
  // A step that hangs past the page's time is stopped with its session; the evidence saved so far is kept.
  const watchdog = setTimeout(() => { outcome.stoppedEarly = `The page ran past its ${options.pageMinutes}-minute limit, so its session was stopped.`; client.kill(); }, (options.pageMinutes + 3) * 60_000);
  watchdog.unref?.();
  const call = async <T = unknown>(name: SessionToolName, input: Record<string, unknown> = {}): Promise<T> => {
    const entry = sessionTools[name];
    const args = "args" in entry && entry.args ? entry.args(input) : input;
    const output = await client.send<T>(entry.command, args);
    shared.transcript.push({ at: new Date().toISOString(), page: page.number, tool: name, input, output: brief(output) });
    return output;
  };
  const tryCall = async <T = unknown>(name: SessionToolName, input: Record<string, unknown> = {}): Promise<T | null> => {
    if (!client.open) return null;
    try {
      return await call<T>(name, input);
    } catch (error) {
      const message = messageOf(error);
      shared.errors.push(`Page ${page.number}, ${name}: ${message.slice(0, 300)}`);
      log(`  ${name} failed: ${message.slice(0, 160)}`);
      // A page that closed, crashed or moved is opened again, so the rest of the plan can go on.
      if (client.open && name !== "reset_page" && /closed|crash|Target|detached|navigat|no longer/i.test(message)) await call("reset_page").catch(() => {});
      return null;
    }
  };
  const checkpoint = () => (client.open ? client.send("checkpoint").catch(() => null) : null);

  const heard: string[] = [];
  const tried: string[] = [];
  const pageFindings: string[] = [];
  const keep = (step: StepResult | null | undefined, label: string) => {
    if (!step) return;
    if (step.speech) heard.push(`${label}: "${step.speech.slice(0, 140)}"`);
    for (const check of step.checks ?? []) pageFindings.push(`${check.rule} (${check.result}) at ${label}`);
  };

  // Start, with one more try for a page that did not open the first time.
  let opened: { site?: string | null; page?: { url: string; title: string } } | null = null;
  for (let attempt = 1; attempt <= 2 && !opened; attempt++) {
    try {
      opened = await call("start_session", { url: page.url, reader, folder, role: options.role ?? null, ready: options.ready ?? null, maskedEvidence: Boolean(options.maskedEvidence), maxSteps: options.stepsPerPage });
    } catch (error) {
      outcome.error = messageOf(error);
      log(`  The page did not open (try ${attempt}): ${outcome.error.slice(0, 160)}`);
      client.kill();
      if (attempt === 2 || /skip|HTTP 4\d\d|needs macOS|needs Windows/i.test(outcome.error)) break;
      await new Promise((done) => setTimeout(done, 5000));
      client = newSession();
    }
  }
  if (!opened) {
    clearTimeout(watchdog);
    outcome.seconds = Math.round((Date.now() - begun) / 1000);
    return { outcome, links: [] as LinkItem[], chosen: [] as string[], site: null as string | null };
  }
  outcome.error = null;
  const info = opened.page ?? { url: page.url, title: "" };
  const here = info.url;
  let links: LinkItem[] = [];
  const chosen: string[] = [];

  const visible = async () => (await tryCall<{ controls: Control[] }>("list_controls", { limit: 200 }))?.controls ?? [];
  const untried = (controls: Control[]) => controls.filter((control) => worth(control) && !shared.tried.has(controlKey(control)));
  const plan = async (state: string, candidates: Control[], withLinks: boolean) => {
    if (!options.planner || shared.aiOff || outcome.planFailures >= 2 || outcome.plans >= options.plansPerPage * 2 || late()) return null;
    outcome.plans++;
    try {
      const answer = await options.planner({
        page: { url: here, title: info.title, number: page.number, of: options.pages }, state,
        controls: rankControls(candidates, 40), tried, heard, findings: [...new Set(pageFindings)],
        links: withLinks ? links.filter((link) => !shared.queued.has(link.url)).slice(0, 25) : [], visited: [...shared.queued], context: options.context ?? [],
      });
      shared.aiFailuresInRow = 0;
      return answer;
    } catch (error) {
      outcome.planFailures++;
      shared.modelFailures++;
      shared.aiFailuresInRow++;
      const message = messageOf(error);
      shared.decisions.push({ page: page.number, state, by: "ai", actions: [], error: message.slice(0, 300) });
      log(`  The AI explorer did not answer usably: ${message.slice(0, 160)}`);
      if (shared.aiFailuresInRow >= 3) {
        shared.aiOff = true;
        log("  The model failed three times in a row, so the scripted picks carry on for the rest of the run.");
      }
      return null;
    }
  };

  // Presses one control (or types into a field) and explores whatever opens, then puts the page back as it was.
  const press = async (control: Control, depth: number, by: Decision["by"], text?: string): Promise<void> => {
    if (late() || !client.open) return;
    shared.tried.add(controlKey(control));
    const beforeList = await visible();
    const before = new Set(beforeList.map((item) => item.ref));
    const label = `${control.role} "${control.name.slice(0, 50)}"`;
    const answer = text
      ? await tryCall<{ refused?: boolean; reason?: string; typed?: StepResult }>("type_text", { ref: control.ref, text })
      : await tryCall<{ refused?: boolean; reason?: string; pressed?: StepResult }>("activate_control", { ref: control.ref });
    if (!answer) return;
    if (answer.refused) {
      outcome.refused++;
      tried.push(`${control.ref} ${label}: refused (${answer.reason?.slice(0, 80) ?? ""})`);
      return;
    }
    const step = ("typed" in answer ? answer.typed : (answer as { pressed?: StepResult }).pressed) ?? null;
    if (text) outcome.typed++;
    else outcome.pressed++;
    if (by === "ai") outcome.byAi++;
    else outcome.byPicks++;
    keep(step, `${text ? `typed "${text}" into` : "pressed"} ${label}`);
    // Moved to another page: that page joins the queue, and this one opens again.
    if (step && step.page.url !== here) {
      tried.push(`${control.ref} ${label}: went to ${step.page.url}`);
      shared.addPage(step.page.url);
      await tryCall("reset_page");
      return;
    }
    const after = await visible();
    const added = after.filter((item) => !before.has(item.ref));
    const dialog = step?.page.dialog ?? null;
    const changed = Boolean(dialog) || added.length > 0;
    tried.push(`${control.ref} ${label}: ${changed ? `opened ${dialog ? `dialog "${dialog}"` : `${added.length} new controls`}` : step?.speech ? `said "${step.speech.slice(0, 60)}"` : "no change heard"}`);
    if (!changed) return;
    outcome.opened++;
    const state = `${dialog ? `Dialog "${dialog}"` : `${added.length} new controls`} open after ${text ? "typing into" : "pressing"} ${label}`;
    // What opened is scanned while it is open, listened to, and explored one level down.
    const scanned = await tryCall<{ findings: { rule: string; result: string }[] }>("scan_page");
    for (const finding of scanned?.findings ?? []) pageFindings.push(`${finding.rule} (${finding.result}) with ${label} open`);
    for (let stop = 0; stop < 3 && !late(); stop++) keep(await tryCall<StepResult>("press_key", { key: "Tab" }), `Tab after ${label}`);
    if (depth < 1) await exploreState(state, untried(added.length ? added : after.filter((item) => item.inDialog)), depth + 1, false);
    // Closed again: Escape, then a Close button, then a second press of a disclosure, then the page opened again.
    const stillOpen = async () => {
      const now = await visible();
      return added.some((item) => now.some((other) => other.ref === item.ref)) || now.some((item) => item.inDialog && !before.has(item.ref));
    };
    await tryCall("press_key", { key: "Escape" });
    if (!await stillOpen()) return;
    const close = (await visible()).find((item) => item.safe && closers.test(item.name) && !before.has(item.ref));
    if (close) {
      await tryCall("activate_control", { ref: close.ref });
      if (!await stillOpen()) return;
    }
    if (!text && (control.states.includes("collapsed") || control.states.includes("not pressed"))) {
      await tryCall("activate_control", { ref: control.ref });
      if (!await stillOpen()) return;
    }
    await tryCall("reset_page");
  };

  const exploreState = async (state: string, candidates: Control[], depth: number, withLinks: boolean): Promise<void> => {
    let left = candidates;
    for (let round = 1; left.length && !late() && client.open && round <= (depth ? 1 : options.plansPerPage); round++) {
      const answer = await plan(state, left, withLinks && round === 1);
      if (!answer) break;
      for (const ref of answer.pages ?? []) {
        const link = links.find((item) => item.ref === refIn(ref, "l"));
        if (link && !chosen.includes(link.url)) chosen.push(link.url);
      }
      for (const note of (answer.notes ?? []).slice(0, 3)) {
        if (shared.notes >= 30) break;
        const ref = refIn(note.control, "c");
        const target = ref ? candidates.find((control) => control.ref === ref) : undefined;
        const said = target ? heard.find((item) => item.includes(`"${target.name.slice(0, 40)}`)) : undefined;
        if (await tryCall("note_finding", { summary: `The AI explorer noted: ${note.about}`.slice(0, 600), ...(target ? { ref: target.ref } : {}), result: "needs-review", ...(said ? { heard: said.slice(0, 400) } : {}) })) shared.notes++;
      }
      const actions = validActions(answer, left);
      shared.decisions.push({ page: page.number, state, by: "ai", actions: actions.map((action) => `${action.do}${action.control ? ` ${action.control.ref} ${action.control.role} "${action.control.name.slice(0, 40)}"` : ""}${action.text ? ` "${action.text}"` : ""}${action.times ? ` x${action.times}` : ""}`) });
      for (const action of actions) {
        if (late() || !client.open) break;
        if (action.do === "press" || action.do === "type") {
          if (!shared.tried.has(controlKey(action.control!))) await press(action.control!, depth, "ai", action.do === "type" ? action.text : undefined);
        } else if (action.do === "tab") {
          for (let stop = 0; stop < Math.min(action.times ?? 3, 10) && !late(); stop++) keep(await tryCall<StepResult>("press_key", { key: "Tab" }), "Tab");
        } else if (action.do === "read" && reader !== "browser-only" && depth === 0) {
          await tryCall("read_page", { items: 200 });
        } else if (action.do === "scan") await tryCall("scan_page");
      }
      await checkpoint();
      if (answer.done || !actions.length) break;
      left = untried(depth === 0 ? await visible() : left);
    }
    // The second way: one of each kind of control the model left untried, as the scripted explorer picks them.
    const rest = pickControls(untried(depth === 0 ? await visible() : left), depth === 0 ? 8 : 3).filter((control) => !shared.tried.has(controlKey(control)));
    if (rest.length) shared.decisions.push({ page: page.number, state, by: "scripted picks", actions: rest.map((control) => `press ${control.ref} ${control.role} "${control.name.slice(0, 40)}"`) });
    for (const control of rest) {
      if (late() || !client.open) break;
      if (!shared.tried.has(controlKey(control))) await press(control, depth, "scripted picks");
    }
    await checkpoint();
  };

  try {
    // 1. The page as it loads: read in reading order, scanned, and listened to at every Tab stop.
    if (reader !== "browser-only") {
      const read = await tryCall<{ checks: { rule: string; result: string }[] }>("read_page", { items: 120 });
      for (const check of read?.checks ?? []) pageFindings.push(`${check.rule} (${check.result}) in the read-through`);
    }
    const scan = await tryCall<{ findings: { rule: string; result: string; element: string | null }[] }>("scan_page");
    for (const finding of scan?.findings ?? []) pageFindings.push(`${finding.rule} (${finding.result})${finding.element ? ` at ${finding.element.slice(0, 60)}` : ""}`);
    const stops = new Set<string>();
    for (let stop = 0; stop < 30 && !late(); stop++) {
      const step = await tryCall<StepResult>("press_key", { key: "Tab" });
      const ref = step?.focused?.ref;
      if (!ref || stops.has(ref)) break;
      stops.add(ref);
      keep(step, `Tab to ${step.focused?.role ?? "element"} "${(step.focused?.name ?? "").slice(0, 40)}"`);
    }
    links = (await tryCall<{ links: LinkItem[] }>("list_links", { limit: 150 }))?.links ?? [];
    await checkpoint();
    // 2. What the model chooses, then the scripted picks for what it left.
    await exploreState("The page as it first loaded", untried(await visible()), 0, true);
  } catch (error) {
    shared.errors.push(`Page ${page.number}: ${messageOf(error).slice(0, 300)}`);
  } finally {
    if (late() && !outcome.stoppedEarly) outcome.stoppedEarly = `The page reached its ${options.pageMinutes}-minute limit, so exploring stopped there.`;
    const summary = `The AI explorer pressed ${outcome.byAi} controls it chose and ${outcome.byPicks} from the scripted picks, typed into ${outcome.typed} fields, and explored ${outcome.opened} menus, dialogs or panels that opened.${outcome.stoppedEarly ? ` ${outcome.stoppedEarly}` : ""}`;
    if (client.open) {
      const ended = await client.send<{ evidence: string }>("end", { summary }).catch((error) => { shared.errors.push(`Page ${page.number}, end_session: ${messageOf(error)}`); client.kill(); return null; });
      outcome.evidence = ended?.evidence ?? null;
    }
    clearTimeout(watchdog);
    const saved = join(folder, "agent-session.json");
    if (!outcome.evidence && existsSync(saved)) outcome.evidence = saved;
    outcome.seconds = Math.round((Date.now() - begun) / 1000);
  }
  return { outcome, links, chosen, site: opened.site ?? null };
}

export async function explore(options: ExploreOptions) {
  const settings: Settings = { pages: 5, pageMinutes: 10, plansPerPage: 6, stepsPerPage: 400, ...options };
  const log = options.log ?? (() => {});
  let start = new URL(options.url);
  const queue: string[] = [start.pathname + start.search];
  const sections = new Set<string>([sectionOf(start.href)]);
  const shared: Shared = {
    tried: new Set(), queued: new Set(queue), decisions: [], transcript: [], errors: [], modelFailures: 0, aiFailuresInRow: 0, aiOff: !options.planner, notes: 0,
    addPage: (url) => { if (!shared.queued.has(url) && shared.queued.size < settings.pages * 4) { shared.queued.add(url); queue.push(url); } },
  };
  const outcomes: PageOutcome[] = [];
  const runStarted = Date.now();
  for (let index = 0; index < queue.length && outcomes.length < settings.pages; index++) {
    const path = queue[index];
    log(`Page ${outcomes.length + 1} of up to ${settings.pages}: ${path}${shared.aiOff && options.planner ? " (scripted picks)" : ""}`);
    const { outcome, links, chosen, site } = await explorePage({ url: new URL(path, start).href, number: outcomes.length + 1 }, settings, shared);
    outcomes.push(outcome);
    // The start page moved to another site: the rest of the run is on that site.
    if (!index && site && site !== start.origin) {
      log(`  The start page moved to ${site}, so the run tests that site.`);
      start = new URL(outcome.url.replace(start.origin, site));
    }
    log(`  ${outcome.evidence ? `${outcome.pressed} pressed (${outcome.byAi} chosen by the AI), ${outcome.typed} typed into, ${outcome.opened} opened, ${outcome.seconds}s` : `Not tested: ${(outcome.error ?? "").slice(0, 160)}`}`);
    // The pages to visit next: the model's picks first, then content links near the start, one for each section.
    let at = index + 1;
    for (const pick of chosen) {
      if (shared.queued.has(pick)) continue;
      shared.queued.add(pick);
      queue.splice(at++, 0, pick);
      sections.add(sectionOf(new URL(pick, start).href));
    }
    // A section not seen yet comes first; when there are too few, more pages of one section fill the list
    // (a small site such as /demo/home.html, /demo/news.html is all one section).
    const later: string[] = [];
    for (const next of nextPages(links, start.href, shared.queued, sections)) {
      const section = sectionOf(new URL(next, start).href);
      if (sections.has(section)) { later.push(next); continue; }
      sections.add(section);
      shared.addPage(next);
    }
    for (const next of later) {
      if (queue.length - index - 1 >= settings.pages - outcomes.length) break;
      shared.addPage(next);
    }
  }

  // One report for the run, from every page's evidence.
  const entries: RunEntry[] = [];
  for (const outcome of outcomes) {
    if (!outcome.evidence) continue;
    const run = JSON.parse(await readFile(outcome.evidence, "utf8")) as Run;
    run.case = `Page ${outcome.number}`;
    run.page ??= outcome.url;
    if (outcome.stoppedEarly) run.errors = [...run.errors ?? [], outcome.stoppedEarly];
    entries.push({ run, source: outcome.evidence });
  }
  const folder = resolve(options.folder);
  const label = options.planner ? options.ai?.label ?? "an AI model" : null;
  const sum = (key: "pressed" | "byAi" | "byPicks" | "typed" | "opened") => outcomes.reduce((total, item) => total + item[key], 0);
  const untested = outcomes.filter((item) => !item.evidence).map((item) => ({ url: item.url, reason: item.error ?? "The page did not open." }));
  const notes = [
    label
      ? `The AI explorer (${label}) chose what to press and type on each page and which pages to visit; the scripted picks pressed one of each kind of control it left untried.${shared.aiOff ? " The model stopped answering during the run, so the scripted picks explored the later pages alone." : ""}`
      : "No AI model was available, so the scripted picks chose what to press. Set A11Y_AI_PROVIDER (auto finds Claude Code, Codex, Gemini CLI or a running Ollama) for the AI explorer.",
    `${outcomes.length - untested.length} of ${outcomes.length} pages tested. ${sum("pressed")} controls pressed (${sum("byAi")} chosen by the AI), ${sum("typed")} fields typed into, ${sum("opened")} menus, dialogs or panels explored. Controls named like Delete, Send, Sign out or Pay were never pressed, and requests that could change data were blocked.`,
    ...(shared.modelFailures ? [`The model did not answer usably ${shared.modelFailures} times; the scripted picks covered those states.`] : []),
    "Verdicts come from the scripted checks at every step. The AI explorer's own notes are needs-review.",
  ];
  const overview = {
    pages: outcomes.map((item) => {
      const run = entries.find((entry) => entry.source === item.evidence)?.run;
      const checks = (run?.checks ?? []) as Check[];
      return { name: `Page ${item.number}`, title: item.url, result: run?.result ?? "blocked", failed: checks.filter((check) => check.result === "fail").length, review: checks.filter((check) => check.result === "needs-review").length };
    }),
    untested, notes, compared: false,
  };
  const title = `Accessibility issues: ${start.host}`;
  const workbook = await writeViolations(join(folder, "violations.xlsx"), entries);
  await writeHtmlReport(join(folder, "details.html"), entries, `Full evidence: ${start.host}`, { workbook, overview });
  const issues = issueList(entries);
  const report = join(folder, "index.html");
  await writeIssueReport(report, {
    title, issues, entries, overview, details: "details.html", workbook: "violations.xlsx",
    meta: [new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC", label ? `explored by the AI explorer (${label})` : "explored by the scripted picks", `${outcomes.length} pages`, options.reader].join(" · "),
  });
  const { path: results, results: data } = await writeResults(join(folder, "results.json"), entries, {
    kind: "agent", title, site: start.origin, role: options.role ?? "signed out", notes, files: { report: "index.html", details: "details.html", workbook: "violations.xlsx" },
  });
  const explorer = {
    url: start.href, reader: options.reader, model: label, seconds: Math.round((Date.now() - runStarted) / 1000),
    pages: outcomes, decisions: shared.decisions, errors: shared.errors, modelFailures: shared.modelFailures, aiStopped: shared.aiOff && Boolean(options.planner),
    queued: [...shared.queued],
  };
  await writeJson(join(folder, "explorer.json"), explorer);
  await writeJson(join(folder, "transcript.json"), shared.transcript);
  return { report, results, summary: data.summary, explorer, issues: issues.length, tested: entries.length };
}
