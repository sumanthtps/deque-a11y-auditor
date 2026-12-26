# Agent first: results for agents, and an agent that runs the audit

The auditor is built for AI agents in two ways:

1. **Results for agents.** `auto`, `audit`, `discover`, `reading-order` and every agent session write `results.json`, one documented file with every issue, what the screen reader said at each control, the reading order, the steps with their screenshots, and what only a person can decide. The MCP tool `get_results` reads it a section at a time. The HTML report lists the same issues, because both come from one list (`issueList` in `src/issues.ts`).
2. **An agent runs the audit.** The AI explorer is the main way the auditor explores a site: an AI model chooses, page by page, which menus, dialogs, tabs, fields and widgets to open and which pages to visit, and a live session with VoiceOver, NVDA or the virtual reader does each step, listens and runs the checks. `npm run agent` and `npm start` use it; Claude, Cursor or another assistant can drive the same session itself through the MCP server.

The verdicts still come from the scripted checks. At every step the session checks what the reader said with the same rules as the Tab pass and the press pass, and the agent's own notes are saved as `needs-review` or `advisory`, never as `fail`.

An app context file tells the agent and every run what the app is, what each page is for and what to leave alone. See [Tell the auditor about your app](#tell-the-auditor-about-your-app).

## Let the AI explorer audit a site

```bash
npm run agent -- /work/interviews
```

With `BASE_URL` in `.env`, a path is enough; a full `https://` address works too. On a Mac the explorer listens with VoiceOver (in Playwright's WebKit: `npx playwright install webkit` once), on Windows with NVDA, and elsewhere with the virtual reader. Keep the browser window in front while a real screen reader speaks. The setup for VoiceOver and NVDA is the same as for `npm run auto` (see [Start here](../README.md#start-here)). `npm start` runs the AI explorer too, when it finds a model.

### The model

It uses the same settings as the other AI checks (`A11Y_AI_PROVIDER`, `A11Y_AI_MODEL`; see [Optional AI checks](../README.md#optional-ai-checks)). With no provider set, it looks in this order for Claude Code, Codex and Gemini CLI (installed and signed in), then for Ollama running on this computer. Ollama with `qwen2.5:7b` is free: `ollama pull qwen2.5:7b`, then `A11Y_AI_PROVIDER=ollama`. The model only chooses; the verdicts come from the scripted checks.

With no model found, `npm run agent` says so and runs the fixed one-page explorer (`--policy scripted`, below), and `npm start` runs the scripted automatic mode, `npm run auto`, as before.

### What it does on each page

Each page gets its own session, with its own browser and screen reader start, so a page that hangs or crashes does not stop the others.

1. The page is opened (a page that does not open gets one more try, except for an HTTP 4xx answer), read from the top with the reading cursor, scanned, and listened to at each Tab stop, up to 30, until focus comes back to a control already reached.
2. The model is shown the controls not tried yet (up to 40, those that open or switch something first), what was tried and what came of it, what the reader said at recent steps, the findings so far, and on the first round up to 25 links to other pages. It answers with what to try, in order: press a control, type a few words into a field, press Tab, read or scan the page. It can also pick the pages to visit next and note speech that would confuse a blind user.
3. Each choice is checked before it is done. A ref that is not listed, a control that is not safe, and one already tried are dropped.
4. When a press opens a dialog, a menu or new controls, that part is scanned while it is open, listened to for three Tab stops, and explored one level down: the model is asked about what opened, and the scripted picks press up to 3 of what it left there. Then it is closed: with Escape, a button named like Close or Done, a second press of a disclosure (a control that said collapsed or not pressed), or by opening the page again. A press that goes to another page adds that page to the list and opens this one again.
5. After the model's rounds (up to `A11Y_AGENT_PLANS`, default 6), the scripted picks press one of each kind of control it left untried, up to 8: the same picks as the fixed explorer.
6. A control tried before in the run, with the same role and name (numbers left out, so "Add item 3" and "Add item 14" are one), is not pressed again. The header menu on every page is pressed once.

The next pages are the model's picks first, then links in the main content before menus, headers and footers, pages near the start page first, and one page for each part of the site.

### When something goes wrong

- A step that fails because the page closed, crashed or moved opens the page again, and the rest of the plan goes on. The error is listed in `explorer.json`.
- A page has `A11Y_PAGE_MINUTES` (default 10). When the time is up, exploring stops on that page and its findings are kept. A step that is still running 3 minutes after that is stopped with its session, and the findings saved after the last completed state are used.
- When the model does not answer usably twice on a page, the scripted picks explore the rest of that page. After three failures in a row, they explore the rest of the run alone, and the report says so.
- `A11Y_AGENT_AI_SECONDS` (default 120) is how long one answer may take. A small model on a laptop can need longer.

### Safety

Everything in [Limits that always hold](#limits-that-always-hold) applies, whatever the model chooses. Typing is only into plain text and search fields: never a password, a sign-in or personal field (name, email, phone, address, card, code) or one that is disabled or read-only, and at most 60 letters, digits, spaces or simple punctuation. `Enter` in a text field is refused, except in a search field, so a form is never sent.

### What it saves

A folder in `results/agent/`, or the one `--output` names:

- `index.html`, `details.html` and `violations.xlsx`: the report, the full evidence and the workbook, as for `npm run auto`.
- `results.json`: the results, with `run.kind` `agent` (see [results.json](#resultsjson)).
- `explorer.json`: what was tested and who chose it: for each page the presses (chosen by the AI or by the scripted picks), fields typed into, what opened, refusals, model rounds and failures, and time; every decision; every error.
- `transcript.json`: every session step, with what was asked and a short form of the answer.
- `pages/01`, `pages/02`, …: each page's own session evidence and screenshots.

No video is recorded in this mode; `A11Y_VIDEO` applies to `npm run auto`.

| Option | Setting in `.env` | What it does |
| --- | --- | --- |
| `--reader voiceover\|nvda\|virtual\|browser-only` | `A11Y_AGENT_READER` | Who listens. Default: VoiceOver on a Mac, NVDA on Windows, the virtual reader elsewhere |
| `--policy ai\|tools\|claude\|scripted` | `A11Y_AGENT_POLICY` | Who decides the steps (below). Default: `ai` when a model is found, otherwise `scripted` |
| `--pages 5` | `A11Y_AGENT_PAGES` | With `ai`: the most pages to test, 1 to 100 |
| | `A11Y_PAGE_MINUTES` | With `ai`: minutes for each page (default 10) |
| | `A11Y_AGENT_PLANS`, `A11Y_AGENT_AI_SECONDS` | With `ai`: model rounds for each page (default 6), and seconds to wait for one answer (default 120) |
| `--steps 120` | | With `tools` and `scripted`: the most steps, 5 to 500 |
| `--output folder` | | Where the folder is saved |
| `--role interviewer\|candidate` | `A11Y_ROLE` | Sign in first, with the credentials in `.env`, as for auto. `signed-out` signs in as no one |
| `--ready selector` | | Wait for this element before the first step on each page |
| `--masked-evidence` | `A11Y_EVIDENCE=masked` | With `--role`: keep readable evidence, typed values masked |

### Who decides the steps

- `--policy ai`: the AI explorer, above. Any model the other AI checks use works, including the AI command line tools.
- `--policy tools`: a model through the AI SDK calls the session tools itself, one at a time, on one page. It needs a model with tool calls: Ollama, Gemini, Groq or the AI Gateway, not a command line tool.
- `--policy claude`: Claude Code (the `claude` command, signed in) drives the auditor's own MCP server. Its shell, file, web and agent tools are turned off for the run.
- `--policy scripted`: no model. A fixed explorer reads one page, scans it, listens at each Tab stop until focus comes back round, presses one of each kind of control that opens, switches or toggles something, and checks what opened. This is what runs when no model is found, and what the CI runs on every change.

With `tools`, `claude` and `scripted`, the program opens the page and ends the session itself, so a model cannot move the session to another site, and the folder holds `agent-session.html`, `agent-session.json`, `agent-session-violations.xlsx`, `results.json` and `transcript.json`.

## Let your assistant audit a page

Add the MCP server to the assistant once (here Claude Code; other assistants are in the [MCP guide](12-cli-mcp-action.md)):

```bash
claude mcp add a11y-auditor -- npx --yes github:sumanthtps/deque-a11y-auditor mcp
```

With npm 12 or later, add `--allow-git=all` after `--yes`.

Then ask, for example: "Use the audit_with_screen_reader prompt on https://staging.example.com/work/interviews." The prompt holds the loop: read the page, listen at each Tab stop, press one of each kind of control, check what opens, note what the checks cannot decide, end the session and read the results. You can also just ask the assistant to audit a page with the live session tools.

### The session tools

| Tool | What it does |
| --- | --- |
| `start_session` | Open a page with `reader` (`voiceover`, `nvda`, `virtual` or `browser-only`) and keep it open. Returns the number of controls and the app context for the page. Optional `role` signs in first, as for the other tools |
| `list_controls` | The page's controls now: a `ref` such as `c12`, the role, the accessible name, states such as expanded or checked, whether it is in a dialog, and `safe` |
| `press_key` | Press `Tab`, `Shift+Tab`, an arrow key, `Home`, `End`, `PageDown`, `PageUp`, `Escape`, `Enter` or `Space`, and return everything the reader said, the focused control and the checks' verdicts |
| `focus_control` | Move focus to a control with Tab from just before it, the way a keyboard user reaches it, and listen. If Tab cannot reach it, it is focused directly and the answer says so |
| `activate_control` | Focus a control and press it (Space for check boxes and switches, Enter otherwise), listen before and after, and check that a new state was said |
| `listen` | What the reader said since the last step, for a message that arrives late |
| `read_page` | Read the page from the top with the reading cursor and check the order against the layout |
| `scan_page` | The scripted page scan (axe-core and the speech rules) on the page as it is now, with a menu or dialog open |
| `screenshot` | The page or one control, with typed values masked. Comes back as an image the assistant can look at |
| `type_text` | Type a few words into a text or search field and listen, for suggestions, a count or an error. Refused for passwords, sign-in and personal fields; nothing is sent |
| `list_links` | Links to other pages on the same site that are safe to open, with the part of the page each is in |
| `reset_page` | Open the start page again as it first loaded, or another path on the same site, after a press moved away or a dialog would not close |
| `note_finding` | Save what the agent noticed, with the speech it is about, as `needs-review` or `advisory` |
| `end_session` | Stop the reader, close the browser and write `results.json`, the report, the evidence and the workbook |

One session runs at a time, and while it is open the other run tools wait for `end_session`, because two screen reader runs at once would mix their speech. A session left alone for 10 minutes ends by itself and saves what it has (`A11Y_AGENT_IDLE_MS`, in milliseconds). A session takes at most 300 steps (`A11Y_AGENT_MAX_STEPS`); after that each step answers that the agent should call `end_session`.

### Limits that always hold

- A control with `safe: false` is never pressed: one whose name sounds like Delete, Submit, Send, Sign in, Pay or the other words in the auditor's list, one that submits a form, downloads or uploads, or leads to another site, and one the app context names. `Enter` and `Space` on such a control are refused too.
- Every request that could change data (anything but GET, HEAD and OPTIONS) is blocked, and so is opening a page on another site or a page the app context skips.
- On a signed-in session, nothing is pressed unless the site is named in `A11Y_TEST_SITE`, as for auto.
- The MCP server opens a local or private address only with `A11Y_MCP_ALLOW_LOCAL=1`. Sign-in uses only the server's environment variables, and no tool takes a password.

## results.json

`auto` and the AI explorer write `results.json` in their output folder, and so does every agent session. `audit`, `discover` and `reading-order` write it beside their report, named after it: `results/discovery.json` gets `results/discovery.results.json`. The MCP tools return its path as `results`.

The format is in [results.schema.json](results.schema.json) (JSON Schema 2020-12). Its sections:

| Section | What it holds |
| --- | --- |
| `run` | What wrote the file (`auto`, `audit`, `discover`, `reading-order`, `agent` or `agent-session`), the site, the role, the screen readers and their versions, the evidence mode, and the app context it read |
| `summary` | The result, the counts of issues by result and severity, and one sentence to read out |
| `pages` | Each page or journey with its result, its purpose from the app context, errors, coverage and its evidence file |
| `issues` | Each problem once, with every place it was found: page, element, selector, who found it, what the reader said there, the screenshot, and the other checks that found the same element. With the fix, the steps to check the fix by hand, and a suggested fix where there is one |
| `components` | What the reader said at each control it reached: at Tab stops, after presses, and at agent steps |
| `readingOrder` | What the reader read, in order, with the places where it jumped back up the screen |
| `steps` | Every step of every run, with what was heard and its screenshot |
| `needsPerson` | The guided yes or no checks only a person can answer |
| `notes`, `files` | The run's notes, and the report, workbook, evidence and video files |

Screenshot and evidence paths are relative to the folder that holds `results.json`. When you change the format in `src/results.ts`, run `npm run results-schema` to write the schema again; a test fails if you forget.

From an assistant, `get_results` takes the path or the run folder, a `section` (default `summary`), and `offset` and `limit` for long lists, and filters by `result`, `page` or `issue`.

## Tell the auditor about your app

Copy the example into the folder you run the auditor from and fill it in:

```bash
cp a11y-context.example.json a11y-context.json
```

Every command reads `a11y-context.json` from that folder. To keep it somewhere else, set `A11Y_CONTEXT=path/to/file.json` in `.env`. The file holds nothing secret, so you can commit it with your tests.

| Field | What to write |
| --- | --- |
| `app` | The app's name (the only field you must fill in) |
| `about`, `users` | What the app does, and who uses it |
| `roles` | Each role and what it does, such as `interviewer` and `candidate` |
| `pages` | For each page: `path` (with `*` for any part, such as `/interview/*`), `name`, `purpose`, `tasks` (what a user must be able to do there), `expect` (what a screen reader user must hear or reach) and `role`. The first entry that matches is used |
| `flows` | The journeys that matter: `name`, `role`, `start` (a path) and `steps` |
| `skip.pages` | Paths never opened, such as `/work/settings/billing*` |
| `skip.controls` | Words in a control's name that mean it is never pressed, such as `End interview` |
| `terms` | The app's own words and what they mean, such as `"Pad": "the shared code editor"` |
| `notes` | Anything else, such as "the table loads after the page" |

What uses it:

- The agent gets the app, the page's purpose, tasks and expectations, the flows that start there, the skip list and the terms, and plans its steps from them. From an assistant, `get_app_context` returns the file, or the part for one page with `url`.
- `auto` does not open the pages in `skip.pages` (the report lists them as untested, "The app context says to skip it"), and no command presses the controls in `skip.controls`.
- `results.json` gives each page its `purpose`.

A file with a mistake, such as a misspelled field or a page with no `purpose`, stops the run at the start with the reason, so a skip list is never ignored without you knowing. The format is in [app-context.schema.json](app-context.schema.json); when the file sits in the repository folder, editors that read JSON Schema, such as VS Code, check it as you type through its `$schema` line.

The context changes what is opened, pressed and told to the agent. It never changes a verdict.
