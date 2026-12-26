// The tools an AI agent uses to run an audit itself: start a live session, list the controls, press keys,
// focus and activate controls, listen, read the page, scan it, take screenshots, note what it notices, and end
// the session to save the results. One table describes them, so the MCP server (mcp-server.ts) and the
// built-in agent (agent.ts) offer exactly the same tools with the same limits.
import { fork } from "node:child_process";
import { z } from "zod";
import { scriptPath } from "./cli.ts";
import type { ChildProcess } from "node:child_process";
import type { Command } from "./agent-session.ts";

export const readerKinds = ["voiceover", "nvda", "virtual", "browser-only"] as const;
export type ReaderKind = typeof readerKinds[number];

// Keys the agent may press. Enter and Space only reach a control that passes the same safety test as activate.
export const agentKeys = ["Tab", "Shift+Tab", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "PageDown", "PageUp", "Escape", "Enter", "Space"] as const;

const longCommands = new Set<Command>(["start", "read", "scan", "end", "reset"]);

// The child process that holds one session, and the commands sent to it.
export class SessionClient {
  private child: ChildProcess | null = null;
  private exited: Promise<void> = Promise.resolve();
  private next = 1;
  private waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private log = "";
  private idle: ReturnType<typeof setTimeout> | null = null;
  onExit: (() => void) | null = null;
  info: { reader: string; folder: string; startedAt: string } | null = null;

  private options: { cwd?: string; idleMs?: number; commandMs?: number; longMs?: number };

  constructor(options: { cwd?: string; idleMs?: number; commandMs?: number; longMs?: number } = {}) {
    this.options = options;
  }

  get open() {
    return Boolean(this.child && this.child.exitCode === null && this.child.signalCode === null);
  }

  get output() {
    return this.log;
  }

  private spawn() {
    // The child's output is kept here, never passed on: in the MCP server, stdout carries the MCP messages.
    const child = fork(scriptPath("agent-session"), [], { cwd: this.options.cwd, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    const keep = (chunk: unknown) => { this.log = (this.log + chunk).slice(-20_000); };
    this.exited = new Promise<void>((done) => child.once("exit", () => done()));
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.on("message", (message: { id: number; ok: boolean; value?: unknown; error?: string }) => {
      const waiter = this.waiting.get(message.id);
      if (!waiter) return;
      this.waiting.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.ok) waiter.resolve(message.value);
      else waiter.reject(new Error(message.error ?? "The session step failed."));
    });
    child.on("exit", () => {
      for (const waiter of this.waiting.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(`The session stopped.${this.log ? ` ${this.log.trim().split("\n").slice(-3).join(" ")}` : ""}`));
      }
      this.waiting.clear();
      if (this.idle) clearTimeout(this.idle);
      this.child = null;
      this.info = null;
      this.onExit?.();
    });
    this.child = child;
  }

  // A session left alone ends by itself and saves what it has, so the screen reader is never left running.
  private touch() {
    if (this.idle) clearTimeout(this.idle);
    const ms = this.options.idleMs ?? 10 * 60_000;
    this.idle = setTimeout(() => { this.send("end", { summary: `Ended after ${Math.round(ms / 60_000)} idle minutes.` }).catch(() => this.kill()); }, ms);
  }

  send<T = unknown>(command: Command, args: Record<string, unknown> = {}): Promise<T> {
    if (command === "start") {
      if (this.open) return Promise.reject(new Error("A session is already open. End it with end_session first."));
      this.spawn();
    } else if (!this.open) {
      return Promise.reject(new Error("No session is open. Start one with start_session."));
    }
    // A session is over only when its process has gone, with the screen reader stopped and the lock free,
    // so the next start_session never finds the last one still closing.
    if (command === "end") return this.request<T>(command, args).then(async (value) => {
      await Promise.race([this.exited, new Promise((done) => setTimeout(done, 15_000).unref())]);
      if (this.open) this.kill();
      await this.exited;
      return value;
    });
    return this.request<T>(command, args);
  }

  private request<T>(command: Command, args: Record<string, unknown>): Promise<T> {
    const id = this.next++;
    const ms = longCommands.has(command) ? this.options.longMs ?? 15 * 60_000 : this.options.commandMs ?? 90_000;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`The ${command} step took longer than ${Math.round(ms / 1000)} seconds, so the session was stopped.`));
        this.kill();
      }, ms);
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.child!.send({ id, command, args });
      this.touch();
    });
  }

  kill() {
    if (!this.child) return;
    this.child.kill("SIGTERM");
    const child = this.child;
    setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL"); }, 10_000).unref();
  }
}

const ref = z.string().regex(/^c\d+$/).describe("A control's ref from list_controls, such as c12.");

// Each tool: what it does, what it takes, and the session command it sends.
export const sessionTools = {
  start_session: {
    title: "Start a live audit session",
    description: "Open a page with a screen reader listening and keep it open, so you can explore it step by step: list_controls, press_key, focus_control, activate_control, type_text, listen, read_page, scan_page, screenshot, note_finding, list_links, reset_page, then end_session to save the results. reader: voiceover (macOS), nvda (Windows), virtual (a simulated reader, any computer) or browser-only. A real reader takes over this computer's speech and keyboard until end_session. One session at a time.",
    input: {
      url: z.string().describe("The page, an http or https address, or a path when BASE_URL is set."),
      reader: z.enum(readerKinds).describe("Who listens. Use voiceover on a Mac and nvda on Windows for real speech."),
      role: z.enum(["interviewer", "candidate"]).optional().describe("Sign in first as this role, with the credentials in the server's environment variables (see sign_in_status)."),
      ready: z.string().min(1).max(300).optional().describe("A CSS selector to wait for before the first step, such as one that exists only when signed in."),
      masked_evidence: z.boolean().optional().describe("With role: keep readable evidence with typed values masked. Only for a test account."),
    },
    command: "start" as Command,
  },
  list_controls: {
    title: "List the controls on the page",
    description: "List the page's controls as it is now, in document order: ref, role, accessible name, states, whether it is inside a dialog, and safe. A control with safe: false is never pressed (its name sounds like Delete, Send, Sign in or Pay, it submits a form, or it leads to another site). Filter by words in the role or name.",
    input: {
      filter: z.string().max(80).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).optional(),
      include_hidden: z.boolean().optional().describe("Also list controls that are not visible."),
    },
    command: "controls" as Command,
    args: ({ include_hidden: hidden, ...rest }: Record<string, unknown>) => ({ ...rest, visibleOnly: !hidden }),
  },
  press_key: {
    title: "Press a key and listen",
    description: `Press one key with the screen reader on and return everything it said, the element that has focus, and the scripted checks' verdicts on that speech (for example a state that was not said, or silence). Keys: ${agentKeys.join(", ")}. Enter and Space are refused on a control that is not safe.`,
    input: { key: z.enum(agentKeys) },
    command: "key" as Command,
  },
  focus_control: {
    title: "Move focus to a control and listen",
    description: "Move focus to a control the way a keyboard user reaches it, with Tab from just before it, and return what the screen reader said there and the verdicts. If Tab cannot reach it, it is focused directly and the answer says so.",
    input: { ref },
    command: "focus" as Command,
  },
  activate_control: {
    title: "Press a control and listen",
    description: "Focus a control and press it with the key its role takes (Space for check boxes and switches, Enter otherwise), then return what the screen reader said before and after and the verdicts, such as a new state that was not announced. Refused for a control that is not safe.",
    input: { ref },
    command: "activate" as Command,
  },
  listen: {
    title: "Listen",
    description: "Return what the screen reader has said since the last step, such as a status message that arrives late.",
    input: { ms: z.number().int().min(500).max(15_000).optional().describe("How long to listen (default 3000).") },
    command: "listen" as Command,
  },
  read_page: {
    title: "Read the page with the reading cursor",
    description: "Read the page from the top with the screen reader's reading cursor (VoiceOver, NVDA or the virtual reader) and check that the reading order follows the screen. Returns what was read, in order, with backward jumps marked.",
    input: { items: z.number().int().min(5).max(500).optional().describe("Most items to read (default 120).") },
    command: "read" as Command,
  },
  scan_page: {
    title: "Scan the page as it is now",
    description: "Run the scripted page scan (axe-core and the speech rules) on the page as it is now, including any menu, dialog or panel you opened. Findings are saved in the session.",
    input: {},
    command: "scan" as Command,
  },
  screenshot: {
    title: "Take a screenshot",
    description: "A screenshot of the page, or of one control, with typed values masked. Saved in the session folder.",
    input: { ref: ref.optional() },
    command: "screenshot" as Command,
  },
  note_finding: {
    title: "Note a finding",
    description: "Save something you noticed that the scripted checks may not decide, such as speech that is said but does not make sense, or a reading order that loses the meaning. Saved as needs-review or advisory with your words and what was heard. Only scripted checks can fail a page.",
    input: {
      summary: z.string().min(5).max(600).describe("What is wrong and why it matters to a screen reader user."),
      ref: ref.optional(),
      result: z.enum(["needs-review", "advisory"]).optional(),
      rule: z.string().max(60).optional().describe("An auditor rule id if one fits, such as sr-name-not-meaningful; otherwise left out."),
      heard: z.string().max(400).optional().describe("The speech the finding is about."),
    },
    command: "note" as Command,
  },
  list_links: {
    title: "List links to other pages on the site",
    description: "List the page's links to other pages on the same site that are safe to open (no sign-out, delete, download or page the app context skips), with the part of the page each is in. To test one, end this session and start a new one on it, or open it with reset_page.",
    input: { limit: z.number().int().min(1).max(500).optional() },
    command: "links" as Command,
  },
  type_text: {
    title: "Type into a field and listen",
    description: "Move focus to a text or search field and type a few words, then return what the screen reader said, such as suggestions, a count or an error. Never a password, a sign-in field, personal details or a code: those are refused. Nothing is sent: Enter in a text field is refused, and requests that change data are blocked.",
    input: { ref, text: z.string().min(1).max(60).describe("Sample words, such as a search term. Letters, digits, spaces and simple punctuation.") },
    command: "type" as Command,
  },
  reset_page: {
    title: "Open the page again",
    description: "Open the session's start page again as it first loaded, or another path on the same site: after a press moved to another page, a menu or dialog would not close, or the page crashed. Refs from list_controls stay the same for the same elements.",
    input: { path: z.string().max(500).optional().describe("A path on the same site, such as /news. Default: the start page.") },
    command: "reset" as Command,
  },
  end_session: {
    title: "End the session and save the results",
    description: "Stop the screen reader, close the browser, and write the results: results.json (the agent-first results, read it with get_results), the evidence JSON, the HTML report and the Excel workbook.",
    input: { summary: z.string().max(1200).optional().describe("Your summary of the session, saved with the report.") },
    command: "end" as Command,
  },
} satisfies Record<string, { title: string; description: string; input: Record<string, z.ZodType>; command: Command; args?: (input: Record<string, unknown>) => Record<string, unknown> }>;

export type SessionToolName = keyof typeof sessionTools;

// The loop an agent follows. The MCP server offers it as a prompt, and npm run agent uses it as the system prompt.
export function auditRecipe({ url, reader, steps = 120, context = [] }: { url: string; reader: string; steps?: number; context?: string[] }) {
  return [
    `Audit ${url} for screen reader users with ${reader}, using the session tools. You have about ${steps} steps.`,
    ...(context.length ? ["", ...context, "Use this to choose what to test first: the page's tasks and expectations, then the flows. It is the team's description, not proof that the page works.", ""] : []),
    "1. start_session with that page and reader. Then read_page once, to hear the page in reading order.",
    "2. list_controls. Press Tab with press_key through the page, at least 15 stops or to the end, and listen to each stop.",
    "3. For each kind of control that changes something on the page (menus, tabs, disclosures, toggles, check boxes, dialogs), activate_control one of each with safe: true. After each, read what was said; if a menu, panel or dialog opened, press Tab inside it, scan_page while it is open, then press Escape and check that focus came back.",
    "4. scan_page on the page as it is at the start.",
    "5. When speech is said but does not tell a user what the control is or does, or the order of what is read loses the meaning, note_finding with what was heard. Do not note what a scripted check already reported.",
    "6. Never try to press a control with safe: false and never ask for a password. If a tool refuses, go on with the next control. start_session returns the app context, if the team wrote one: follow its tasks, expectations and skip list.",
    "7. end_session with a short summary of what you covered and what a person should check. Then get_results with section issues.",
  ].join("\n");
}
