// The AI explorer's loop, with a pretend session and a pretend model, so no browser or model is needed:
// what it presses, what it skips, how it recovers, and when the scripted picks take over.
// test/verify-agent.ts runs it in a real browser.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { controlKey, explore, nextPages, planPrompt, planSchema, rankControls, validActions } from "../src/ai-explorer.ts";
import type { Plan, PlanInput, SessionLike } from "../src/ai-explorer.ts";
import type { Command, Control } from "../src/agent-session.ts";

const control = (ref: string, role: string, name: string, states: string[] = [], extra: Partial<Control> = {}): Control => ({ ref, role, name, states, visible: true, safe: true, inDialog: false, ...extra });

// A pretend site: two pages, each with a menu that opens two items, a link that goes to another page, a delete
// button that is not safe, a search field, and a "Close" that the menu needs.
function fakeSite({ crashOn = "" }: { crashOn?: string } = {}) {
  const log: { command: Command; args: Record<string, unknown>; page: string }[] = [];
  let sessions = 0;
  const make = (): SessionLike => {
    sessions++;
    let page = "";
    let folder = "";
    let menuOpen = false;
    let open = false;
    let crashed = false;
    const base = () => [
      control("c1", "button", "Menu", [menuOpen ? "expanded" : "collapsed"]),
      control("c2", "link", "About us"),
      control("c3", "button", "Delete account", [], { safe: false, why: "its name sounds like it could change or send data" }),
      control("c4", "searchbox", "Search"),
      control("c5", "button", "Like"),
      control("c6", "button", "Share"),
      control("c7", "tab", "Reviews", ["not selected"]),
    ];
    const visible = () => [...base(), ...(menuOpen ? [control("c8", "menuitem", "Settings"), control("c9", "button", "Close")] : [])];
    const step = (speech: string, extra: Record<string, unknown> = {}) => ({ step: 1, key: "Enter", speech, focused: null, checks: [], page: { url: page, title: "Page", dialog: menuOpen ? "Menu" : null }, ...extra });
    return {
      get open() { return open; },
      kill() { open = false; },
      async send<T>(command: Command, args: Record<string, unknown> = {}): Promise<T> {
        log.push({ command, args, page });
        if (crashed && command !== "reset" && command !== "end" && command !== "checkpoint") throw new Error("Target page, context or browser has been closed");
        const answer = (value: unknown) => value as T;
        switch (command) {
          case "start":
            page = new URL(String(args.url)).pathname;
            folder = String(args.folder);
            if (page === "/broken") throw new Error("The page returned HTTP 500.");
            open = true;
            return answer({ site: page === "/moved" ? "https://other.test" : new URL(String(args.url)).origin, page: { url: page, title: "Page" } });
          case "controls": return answer({ total: visible().length, controls: visible() });
          case "links": return answer({ total: 2, links: [{ ref: "l1", url: "/about", text: "About us", region: "main" }, { ref: "l2", url: "/help", text: "Help", region: "footer" }] });
          case "key":
            if (args.key === "Escape") menuOpen = false;
            return answer(step("", { focused: { ref: "c1", role: "button", name: "Menu", states: [] } }));
          case "activate": {
            const ref = String(args.ref);
            if (ref === crashOn) { crashed = true; throw new Error("Target page, context or browser has been closed"); }
            if (ref === "c3") return answer({ refused: true, reason: "It is not pressed because its name sounds like it could change or send data." });
            if (ref === "c1") menuOpen = !menuOpen;
            if (ref === "c9") menuOpen = false;
            if (ref === "c2") return answer({ pressed: { ...step("About us, link"), page: { url: "/about", title: "About", dialog: null } } });
            return answer({ pressed: step(`${ref} pressed`) });
          }
          case "type": return answer({ typed: step(`typed ${String(args.text)}`) });
          case "reset": crashed = false; menuOpen = false; return answer({ page: { url: page } });
          case "read": return answer({ items: 3, checks: [] });
          case "scan": return answer({ findings: [] });
          case "note": return answer({ saved: true });
          case "checkpoint":
          case "end": {
            const evidence = join(folder, "agent-session.json");
            await mkdir(dirname(evidence), { recursive: true });
            await writeFile(evidence, JSON.stringify({ case: "Agent session", target: page, result: "scan-complete", checks: [], navigation: [], errors: [], review: [], startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() }));
            if (command === "end") open = false;
            return answer({ evidence });
          }
          default: return answer({});
        }
      },
    };
  };
  return { make, log, sessions: () => sessions };
}

const quiet = () => {};

test("the plan schema takes a plain answer, and the prompt lists controls, links and what was heard", () => {
  const plan = planSchema.parse({ actions: [{ do: "press", control: "c1" }, { do: "type", control: "c4", text: "shoes" }], pages: ["l1"], done: false });
  assert.equal(plan.actions.length, 2);
  const prompt = planPrompt({ page: { url: "/", title: "Home", number: 1, of: 5 }, state: "The page as it first loaded", controls: [control("c1", "button", "Menu", ["collapsed"])], tried: ["c5 button \"Like\": said \"Like\""], heard: ["Tab to button \"Menu\": \"Menu, collapsed, button\""], findings: [], links: [{ ref: "l1", url: "/about", text: "About", region: "main" }], visited: ["/"], context: [] } satisfies PlanInput);
  assert.match(prompt, /c1 button "Menu" \[collapsed\]/);
  assert.match(prompt, /l1 \/about "About" \(main\)/);
  assert.match(prompt, /Menu, collapsed, button/);
});

test("only listed refs are used, each once; a type action needs a text field; refs inside words are found", () => {
  const candidates = [control("c1", "button", "Menu"), control("c4", "searchbox", "Search")];
  const actions = validActions({ actions: [{ do: "press", control: "c99" }, { do: "press", control: "c1 button Menu" }, { do: "press", control: "c1" }, { do: "type", control: "c1", text: "x" }, { do: "type", control: "c4", text: "red <shoes>" }, { do: "tab", times: 3 }] } as Plan, candidates);
  assert.deepEqual(actions.map((action) => [action.do, action.control?.ref ?? null, action.text ?? null]), [["press", "c1", null], ["type", "c4", "red shoes"], ["tab", null, null]]);
});

test("controls that open things come first for the model; the same control on another row has one key", () => {
  const ranked = rankControls([control("c1", "link", "Home"), control("c2", "button", "Save"), control("c3", "button", "Filters", ["collapsed"]), control("c4", "checkbox", "Remember", ["not checked"])]);
  assert.deepEqual(ranked.map((item) => item.ref), ["c3", "c4", "c2", "c1"]);
  assert.equal(controlKey(control("c1", "button", "Add item 3 to cart")), controlKey(control("c9", "button", "Add item 14 to cart")));
});

test("pages next: content links first, then a section not visited, never one already queued", () => {
  const next = nextPages([{ url: "/legal", region: "footer" }, { url: "/news/a", region: "main" }, { url: "/shop", region: "navigation" }, { url: "/", region: "main" }], "https://site.test/", new Set(["/"]), new Set(["/"]));
  assert.deepEqual(next, ["/news/a", "/shop", "/legal"]);
});

test("the AI explorer presses what the model picks, explores the menu it opened, closes it, and never presses an unsafe control", async () => {
  const site = fakeSite();
  const folder = await mkdtemp(join(tmpdir(), "ai-explorer-"));
  const seen: PlanInput[] = [];
  const planner = async (input: PlanInput): Promise<Plan> => {
    seen.push(input);
    if (input.state.startsWith("The page")) return { actions: [{ do: "press", control: "c3" }, { do: "press", control: "c1" }, { do: "type", control: "c4", text: "help" }], pages: ["l2"], notes: [{ control: "c5", about: "Like is said without what it likes." }], done: true };
    return { actions: [{ do: "press", control: "c8" }], done: true };
  };
  const run = await explore({ url: "https://site.test/", reader: "virtual", folder, planner, pages: 2, session: site.make, log: quiet });
  const page1 = site.log.filter((entry) => entry.page === "/");
  const pressed = page1.filter((entry) => entry.command === "activate").map((entry) => entry.args.ref);
  // c3 (Delete) is not safe, so the model's pick of it is dropped before it reaches the session; the menu is
  // opened, its item pressed, and the menu closed again.
  assert.ok(!pressed.includes("c3"));
  assert.deepEqual(pressed.slice(0, 2), ["c1", "c8"]);
  assert.ok(page1.some((entry) => entry.command === "key" && entry.args.key === "Escape"), "the opened menu is closed with Escape");
  assert.ok(page1.some((entry) => entry.command === "type" && entry.args.text === "help"));
  assert.ok(page1.some((entry) => entry.command === "note"));
  assert.ok(seen.some((input) => input.state.includes("open after pressing button \"Menu\"")), "the model is asked about the menu while it is open");
  // The model picked /help (l2) over the content link, so it is visited second.
  assert.deepEqual(run.explorer.pages.map((page) => page.url), ["https://site.test/", "https://site.test/help"]);
  // The menu and the other controls tried on page 1 are not pressed again on page 2.
  const page2 = site.log.filter((entry) => entry.page === "/help" && entry.command === "activate").map((entry) => entry.args.ref);
  assert.ok(!page2.includes("c1") && !page2.includes("c8"), `page 2 pressed ${page2.join(", ")}`);
  assert.ok(run.explorer.pages[0].byAi >= 2 && run.explorer.pages[0].byPicks >= 1, "the scripted picks press what the model left");
  const results = JSON.parse(await readFile(run.results, "utf8"));
  assert.equal(results.run.kind, "agent");
  assert.match(results.notes.join(" "), /AI explorer/);
  assert.match(await readFile(run.report, "utf8"), /<html/i);
});

test("a press that goes to another page queues that page and opens this one again", async () => {
  const site = fakeSite();
  const folder = await mkdtemp(join(tmpdir(), "ai-explorer-"));
  const run = await explore({ url: "https://site.test/", reader: "browser-only", folder, planner: async () => ({ actions: [{ do: "press", control: "c2" }], done: true }), pages: 2, session: site.make, log: quiet });
  assert.ok(site.log.some((entry) => entry.command === "reset"), "the page is opened again after the link moved away");
  assert.equal(run.explorer.pages[1].url, "https://site.test/about");
});

test("when the model fails, the scripted picks explore; after three failures in a row the model is not asked again", async () => {
  const site = fakeSite();
  const folder = await mkdtemp(join(tmpdir(), "ai-explorer-"));
  let asked = 0;
  const run = await explore({ url: "https://site.test/", reader: "virtual", folder, planner: async () => { asked++; throw new Error("model timed out"); }, pages: 3, session: site.make, log: quiet });
  assert.equal(run.explorer.aiStopped, true);
  assert.equal(asked, 3);
  assert.ok(run.explorer.pages.every((page) => page.byPicks > 0 || page.pressed === 0));
  assert.ok(run.explorer.pages[0].byPicks >= 2);
});

test("a page that crashes is opened again and the run goes on; a page that does not open is reported, not fatal", async () => {
  const site = fakeSite({ crashOn: "c5" });
  const folder = await mkdtemp(join(tmpdir(), "ai-explorer-"));
  const run = await explore({ url: "https://site.test/", reader: "virtual", folder, planner: async (input) => (input.state.startsWith("The page") ? { actions: [{ do: "press", control: "c5" }, { do: "press", control: "c6" }], done: true } : { actions: [], done: true }), pages: 1, session: site.make, log: quiet });
  const after = site.log.slice(site.log.findIndex((entry) => entry.command === "activate" && entry.args.ref === "c5"));
  assert.ok(after.some((entry) => entry.command === "reset"));
  assert.ok(after.some((entry) => entry.command === "activate" && entry.args.ref === "c6"), "the plan goes on after the crash");
  assert.ok(run.explorer.errors.some((line) => /closed/.test(line)));

  const broken = fakeSite();
  const second = await explore({ url: "https://site.test/broken", reader: "virtual", folder: await mkdtemp(join(tmpdir(), "ai-explorer-")), planner: null, pages: 1, session: broken.make, log: quiet });
  assert.equal(second.explorer.pages[0].evidence, null);
  assert.match(second.explorer.pages[0].error ?? "", /HTTP 500/);
  assert.equal(broken.sessions(), 2, "a page that did not open gets one more try");
});

test("with no model, the scripted picks explore every page alone", async () => {
  const site = fakeSite();
  const run = await explore({ url: "https://site.test/", reader: "virtual", folder: await mkdtemp(join(tmpdir(), "ai-explorer-")), planner: null, pages: 1, session: site.make, log: quiet });
  assert.equal(run.explorer.model, null);
  assert.ok(run.explorer.pages[0].byPicks >= 2 && run.explorer.pages[0].byAi === 0);
  assert.ok(!site.log.some((entry) => entry.command === "activate" && entry.args.ref === "c3") || run.explorer.pages[0].refused > 0);
});

test("a start page that moved to another site: the next pages are on the new site", async () => {
  const site = fakeSite();
  const run = await explore({ url: "https://site.test/moved", reader: "virtual", folder: await mkdtemp(join(tmpdir(), "ai-explorer-")), planner: null, pages: 2, session: site.make, log: quiet });
  assert.equal(new URL(run.explorer.pages[1].url).origin, "https://other.test");
});
