# Deque accessibility auditor

Checks how a web page sounds to a screen reader user. The auditor drives a real browser and a real screen reader (VoiceOver on macOS, NVDA on Windows), follows a keyboard journey, and checks it against Deque checkpoints **2.4.3.a Focus Order**, **4.1.2.a Name, Role, Value**, and **4.1.3.a Status Messages**. Each run writes an HTML report, JSON evidence, and an Excel workbook with screenshots.

Its accuracy is measured against W3C ARIA-AT, where people recorded what screen readers actually said: see [accuracy and limits](docs/guides/12-accuracy-and-limits.md).

## Start here

You need Node.js 24.2 or later and Git. Then, on a Mac, Windows or Linux computer:

```sh
git clone https://github.com/sumanthtps/deque-a11y-auditor.git
cd deque-a11y-auditor
npm ci
npm start
```

`npm start` is the one command to remember. It checks what a run needs and asks for what is missing, one question at a time:

1. **The browser.** If Playwright's Chromium is not installed, it offers to install it (`npx playwright install chromium`).
2. **The site.** If there is no `.env` file, it makes one from `.env.example` and asks for the site's address and the page to start from. Your answers are saved in `.env`, which `.gitignore` keeps out of git.
3. **A test site.** If `.env` has a test account, the run signs in and presses buttons, which can change data. It asks whether the site is a test site before it does, and otherwise checks the pages without pressing anything.
4. **The screen reader.** On a Mac it checks that VoiceOver can be controlled with AppleScript; on Windows, that NVDA is installed. If not, it says how to set it up and offers to run without a screen reader this time.

5. **Who explores.** The AI explorer is the main way: an AI model chooses what to open, type and press on each page and which pages to visit, and the screen reader listens at every step. It looks for Claude Code, Codex or Gemini CLI (installed and signed in), then for Ollama running on your computer (free: `ollama pull qwen2.5:7b`). With VoiceOver it needs Playwright's WebKit, which it offers to install. With no model, or with `A11Y_EXPLORER=scripted` in `.env`, the scripted automatic mode (`npm run auto`) runs instead, and it runs too if the AI explorer cannot finish.

Then it prints what will happen, runs the AI explorer or the automatic mode, and opens the report, `results/auto/index.html`, in your browser. Run `npm start` again at any time; once everything is in place it asks nothing.

Only test sites you own or have permission to test.

### One-time screen reader setup

**macOS, VoiceOver:**

1. Open **VoiceOver Utility**: press Command-Space, type `VoiceOver Utility`, and press Return. It is also in Applications > Utilities.
2. In the **General** category, turn on **Allow VoiceOver to be controlled with AppleScript**.
3. Turn VoiceOver on once with Command-F5, close its welcome window if one shows, and turn it off again with Command-F5, so the window does not appear during a run.
4. Run `npm start`. The first time, macOS asks whether your terminal (for example "Terminal" or "Visual Studio Code") may control "VoiceOver". Click **Allow** (**OK** on older macOS).

If you clicked **Don't Allow**, open **System Settings > Privacy & Security > Automation**, find your terminal or editor in the list, and turn on **VoiceOver** under it. An app appears in that list only after it has asked once.

The run needs no Accessibility permission: the default driver only reads VoiceOver through AppleScript, and the keys go to the browser through Playwright. Accessibility is needed only for [Safari runs and `--mac-driver guidepup`](docs/01-setup.md#when-macos-needs-accessibility-permission). While VoiceOver reads, leave the keyboard and mouse alone and keep the desktop visible.

**Windows, NVDA:**

```sh
npx guidepup setup
npx guidepup install nvda
```

Keep the Windows session unlocked while NVDA reads.

**Linux** has no screen reader for the auditor. `npm start` runs the page checks only, and says so.

### Signed-in pages

Add the test account to `.env` and run `npm start` again:

```sh
HR_INTERVIEWER_EMAIL=interviewer@yoursite.com
HR_INTERVIEWER_PASSWORD="put it in quotes if it has a # or spaces"
```

The run then signs in as the interviewer (email page, then password page) before it starts. Every other choice is a line in `.env` too, such as `A11Y_ROLE=signed-out`, `A11Y_SCREEN_READER=off` or `A11Y_MAX_PAGES=5`: [automatic mode](docs/10-automatic-mode.md) lists them all. `npm run cli -- doctor` checks the setup without running anything, and `npm run cli -- doctor --sign-in` also tries the sign-in.

### Other ways to run

```sh
npm run audit -- --browser-only                                   # the bundled practice journey, no screen reader: results/browser-only.html
npm run audit                                                      # the same journey with VoiceOver (Mac, also needs: npx playwright install webkit) or NVDA (Windows)
npm run audit -- --url https://staging.yoursite.com/ --case cases/your-journey.json   # your own keyboard journey
```

[Writing a journey](docs/02-authoring.md) explains the case file.

An Electron desktop app is tested from its first window, with the same checks and screen readers:

```sh
npm run auto -- --electron ../your-app   # the app's folder; a packaged app is A11Y_ELECTRON_EXECUTABLE in .env
```

[Audit an Electron desktop app](docs/14-electron-apps.md) has the settings and limits. Native Mac and Windows apps are not supported yet.

Other commands sign in with `--sign-in`:

```sh
npm run sign-in -- --role interviewer                          # saves .auth/interviewer.json, reused while it works
npm run discover -- --url /your/interviewer/page --role interviewer --sign-in --landing-ready '[data-test-id=interviewer-home]'
```

Replace the page path and the `--landing-ready` selector with ones from your site. A journey can also switch between the two roles, one window each, with the interview link passed from the interviewer to the candidate. [Use separate role sessions](docs/04-roles-and-auth.md) has every setting, the journey format, and what to do for two-step codes or single sign-on.

## What a report shows

Every audit writes three files next to each other in `results/`:

- **HTML report**: each step of the journey with a screenshot of the focused element, framed green for a pass and red for a failure; what the screen reader said; the focus order map; findings grouped by checkpoint; and, when turned on, a [video of the run](#video-of-each-run) with captions.
- **Excel workbook** (`*-violations.xlsx`): one row per finding in Deque's column layout, with links to screenshots. The HTML report also has a **Download Excel and screenshots** button with everything in one ZIP.
- **JSON evidence**: everything above, for scripts and CI.

Each run opens with a summary: how many tested checkpoints passed, and the findings by result and severity. Most findings also carry a **suggested fix**: the element's own code as it is now, and the same code changed, with a Copy button. Where the fix can be tried, the auditor applies it to the page, runs the rule again, and marks it "Checked: the rule passes with this change" or "Checked: the rule still fails".

Findings that a script cannot decide, such as whether alt text fits its image, whether a link makes sense in its sentence, whether captions match the speech, or whether a page title names the page, come with a **guided check**: a yes or no question beside the finding. The answers are saved in the report's JSON, so **Download JSON** keeps them and a report rebuilt from that file shows them. They are a person's judgment and never change the scripted result. See [guided checks](docs/05-reports-and-exports.md#guided-checks).

To see what changed since an earlier run, compare the two: `npm run compare -- --baseline results/last-week --current results/today` lists the findings that are new, fixed, and still open, and writes the later run's report with a **New** badge on each new finding. `--fail-on-new` exits 1 only when a new finding is a failure. See [compare two runs](docs/05-reports-and-exports.md#compare-two-runs).

To share a report outside your team, add `--redact-screenshots` to `audit`, `suite`, or `report`. Screenshots inside the HTML report and its download are then pixelated so that page text can't be read, and any report built later from that evidence, such as the merged CI report, stays pixelated. The PNG files saved next to the report are not changed, so share the HTML file on its own.

A sample report from the bundled practice page is in [docs/sample-report](docs/sample-report/README.md). Run `npm run verify:browser` to make a fresh set, including a failing one (`results/browser-focus.html`).

## How it works

```mermaid
flowchart LR
  case[Journey file or URL] --> browser[Playwright and Chromium]
  browser --> reader[VoiceOver or NVDA]
  browser --> silent[axe-core, page rules, keyboard pass]
  browser --> map[Full-page focus order map]
  reader --> verdicts[Scripted pass or fail per step]
  silent --> verdicts
  map --> sequence[Direction and context checks]
  verdicts --> reports[HTML, Excel, JSON]
  sequence --> reports
  verdicts -. optional .-> ai[AI second opinion and vision check]
  map -. optional .-> ai
  ai -. advisory .-> reports
```

Verdicts come only from what the browser and the screen reader actually did. The AI checks are optional, run on free models or a CLI you already use, and never change a verdict. The [architecture guide](docs/guides/architecture.md) lists every part and file.

The code is TypeScript. The npm scripts run the source in `src/` directly, because Node.js 24 strips the types itself. The command line tool, the MCP server, and the GitHub Action run the compiled `dist/` folder, which `npm ci` builds. `npm run typecheck` checks the types, and `npm run build` rebuilds `dist/` after a change.

## Settings

Environment variables, all optional:

| Variable | Default | What it does |
|---|---|---|
| `A11Y_AI_PROVIDER` | `auto` for `ai-review` and `--vision`, otherwise off | `auto`, `ollama`, `gemini`, `groq`, `gateway`, `cli:claude`, `cli:codex`, `cli:gemini`, or `cli:ollama` |
| `A11Y_AI_MODEL` | each provider's default (`qwen2.5:7b` for Ollama, `gemini-2.5-flash`, `llama-3.3-70b-versatile` for Groq) | the model to use; for the vision check pick a vision model, such as `qwen2.5vl:3b` |
| `A11Y_AI_CLI` | the tool's usual command | path to the Claude Code (or other) command if it is not on the PATH |
| `A11Y_AI_CONCURRENCY` | 2 (Ollama 1; rate-limited free tiers always 1) | AI calls at once |
| `A11Y_AI_CACHE` | `.cache/a11y-ai` | folder for cached AI answers, or `off` |
| `OLLAMA_HOST` | `http://127.0.0.1:11434` | where Ollama runs |
| `GEMINI_API_KEY` or `GOOGLE_API_KEY` | none | Gemini free tier key |
| `GROQ_API_KEY` | none | Groq free tier key |
| `AI_GATEWAY_API_KEY` | none | Vercel AI Gateway key, with `A11Y_AI_MODEL` set to a gateway model ID |
| `A11Y_PLAN_MODEL`, `A11Y_JUDGE_MODEL` | none | older names for the model, still read |
| `A11Y_VISION_MODEL` | none | the vision model for AI judgment checks on images, such as `qwen2.5vl:3b`; without one, alt text is not judged, because a text model cannot see the picture |
| `A11Y_VERAPDF` | `verapdf` | path to the veraPDF command, for checking linked PDFs |
| `A11Y_VIDEO` | `all` | video of each run: `all`, `failures` (keep it only when the run did not pass), or `off`; `--video` on `audit` and `suite` does the same. `auto` records every window: the page scan, the window that presses controls, and the screen reader's read-through |
| `A11Y_SCREENSHOTS` | `on` | screenshots of the run in `auto`: each page as it loaded and what each press opened; `off` keeps only the picture of each issue's element |
| `A11Y_VIDEO_SIZE` | `medium` | `small` (640x360), `medium` (960x540), `large` (1280x720), or `WIDTHxHEIGHT` up to 1920x1080; `--video-size` does the same |
| `A11Y_VIDEO_FPS` | `10` | frames a second, 1 to 30 |
| `A11Y_VIDEO_QUALITY` | `70` | picture quality of each frame, 10 to 100 |
| `A11Y_VIDEO_OVERLAYS` | `auto` | step titles drawn on the video: `on`, `off`, or `auto` (off with a real screen reader, so it never reads them) |
| `A11Y_CONTEXT` | `a11y-context.json` | the app context file: what the app and each page are for, the flows, and what never to open or press ([guide](docs/13-agent-first.md#tell-the-auditor-about-your-app)) |
| `A11Y_EXPLORER` | `ai` | who explores in `npm start`: `ai`, the AI explorer when a model is found, or `scripted`, the automatic mode |
| `A11Y_AGENT_READER`, `A11Y_AGENT_POLICY` | the computer's reader; `ai` when a model is found, otherwise `scripted` | who listens and who decides the steps in `npm run agent` |
| `A11Y_AGENT_PAGES`, `A11Y_AGENT_PLANS`, `A11Y_AGENT_AI_SECONDS` | `5`, `6`, `120` | the AI explorer: the most pages, the model rounds for each page, and the seconds to wait for one answer. `A11Y_PAGE_MINUTES` limits each page, as for auto |
| `A11Y_AGENT_IDLE_MS`, `A11Y_AGENT_MAX_STEPS` | `600000`, `300` | when an idle MCP session ends by itself, and the most steps a session takes |

In GitHub Actions, set these under **Settings > Secrets and variables > Actions**:

| Name | Kind | Default | Used by |
|---|---|---|---|
| `A11Y_AI_PROVIDER`, `A11Y_AI_MODEL` | variable | `ollama`, `qwen2.5:7b` | the AI judge in the accuracy workflow |
| `A11Y_VISION_PROVIDER`, `A11Y_VISION_MODEL` | variable | `ollama`, `qwen2.5vl:3b` | the vision job |
| `A11Y_REVIEW_MODELS` | variable | `ollama:qwen2.5-coder:7b,ollama:llama3.1:8b` | the multi-model pull request review |
| `A11Y_REVIEW_MIN_CATCH` | variable | `0.6` | share of seeded bugs the AI reviewers must catch in the calibration job |
| `A11Y_REVIEW_MAX_CHUNKS` | variable | `12` | parts of a diff the AI reviewers read, the ones with the most new code first |
| `MAC_SR_SHARDS` | variable or run input | `2` | macOS machines that share the VoiceOver audits, one reader per machine |
| `WINDOWS_SR_SHARDS` | variable or run input | `2` | Windows machines that share the NVDA audits, one reader per machine |
| `SILENT_SHARDS` | variable or run input | `auto` (one per case, at most 4) | machines for browser-only audits |
| `A11Y_VIDEO`, `A11Y_VIDEO_SIZE` | variable or run input | `all`, `medium` | video of each audited run in CI |
| `A11Y_VIDEO_FPS`, `A11Y_VIDEO_QUALITY`, `A11Y_VIDEO_OVERLAYS` | variable | `10`, `70`, `auto` | the rest of the video settings |
| `GEMINI_API_KEY`, `GROQ_API_KEY`, `AI_GATEWAY_API_KEY` | secret | none | only if you choose that provider |

Keys belong in your shell, a local `.env` file that Git ignores, or Actions secrets. Never commit them.

Command options such as `--browser`, `--focus-ms`, `--speech-ms`, `--vision`, `--vision-batch`, and `--no-focus-map` are listed in [running audits](docs/03-running-audits.md).

## Optional AI checks

AI checks give a second opinion on what a screen reader announced. They never change a result, and they can run for free:

```sh
npm run ai-review -- results/voiceover.json                                  # picks an installed AI CLI or a running Ollama
A11Y_AI_PROVIDER=cli:claude npm run ai-review -- results/voiceover.json     # Claude Code, already signed in
A11Y_AI_PROVIDER=ollama npm run ai-review -- results/voiceover.json         # Ollama on this computer
A11Y_AI_PROVIDER=gemini GEMINI_API_KEY=... npm run ai-review -- results/nvda.json  # Gemini free tier
```

`cli:gemini`, `cli:codex`, `cli:ollama`, and `groq` work too. In GitHub Actions, the accuracy workflow runs a free model in Ollama on the runner, with no setup. See [step 11](docs/11-accuracy-and-ai.md).

### Use an AI command line tool you already have

With no `A11Y_AI_PROVIDER`, `auto` is used: the first of Claude Code, Codex, and Gemini CLI that is installed, then Ollama if it is running. Each tool must already be signed in; the auditor never signs in for you.

| Tool | Set up once | Use | Screenshots for the vision check |
|---|---|---|---|
| Claude Code | `npm install -g @anthropic-ai/claude-code`, then run `claude` once and sign in | `A11Y_AI_PROVIDER=cli:claude` | Yes, read with its Read tool |
| Codex | `npm install -g @openai/codex`, then `codex login` | `A11Y_AI_PROVIDER=cli:codex` (`A11Y_AI_MODEL` picks the model) | Yes, passed with `codex exec -i` |
| Gemini CLI | `npm install -g @google/gemini-cli`, then run `gemini` once and sign in | `A11Y_AI_PROVIDER=cli:gemini` | Yes, as `@file` references |
| Ollama | Install from ollama.com, then `ollama pull qwen2.5:7b` and, for vision, `ollama pull qwen2.5vl:3b` | `A11Y_AI_PROVIDER=ollama` (API) or `cli:ollama` | Yes, with a vision model in `A11Y_AI_MODEL` |

If a tool is missing, the AI step is skipped with a message that says which one, and the audit still finishes.

These settings keep CLI runs fast:

- `A11Y_AI_CONCURRENCY`: how many AI calls run at once. The default is 2 (1 for Ollama, and always 1 for rate-limited free tiers).
- `A11Y_AI_CACHE`: answers are cached in `.cache/a11y-ai`, keyed by the model, prompt, and screenshots, so an unchanged page costs nothing the second time. Set it to another folder, or to `off`.
- Steps are sent in batches (`--vision-batch`, default 4), one call per batch rather than one per step. Each answer is checked against a JSON schema; a malformed answer gets one more try.

## Focus order map, sequence checks, and the vision check

Every audit now takes a full-page screenshot at the start (after scrolling once so lazy content loads) and draws a **focus order map** on it: each focused element is framed and numbered, with arrows from step to step. Opening a dialog or moving to another page starts a new map. The maps are in the HTML report and in the Excel and screenshots download.

Each step is also compared with the steps before it, from element positions and the page itself. These findings are marked Needs review and never change a verdict:

- a Tab that moves back up the page or backwards along a row (Shift+Tab the other way)
- a visible label that is not part of the accessible name (WCAG 2.5.3)
- focus on an element with no visible size, or outside an open modal dialog
- entering a group, dialog, list, or table column without its name or item count being heard

Add `--vision` to send each step to an AI vision model as well:

```sh
npm run audit -- --vision                       # with a screen reader
npm run audit -- --browser-only --vision        # browser only
npm run vision -- results/voiceover.json        # on a report you already have
```

The model gets a view cut from the map around each step and its neighbours, sized to stay sharp, not the whole page. It looks for visible labels missing from the spoken name, visible text that was never announced, moves that look out of order, and visible groups that were not named. Focus direction is decided from positions; the model only backs that up. Its findings are advisory.

## Video of each run

Every run records a video of the page while it runs, so you can watch what was tested again later. `A11Y_VIDEO=off` in `.env` (or `--video off`) turns it off:

```sh
npm run audit                                      # every run, with its video
A11Y_VIDEO=failures A11Y_VIDEO_SIZE=small npm run suite   # only runs that did not pass, smaller files
A11Y_VIDEO=off npm run auto                        # no video
```

- **The whole run.** `auto` records every window it uses: each page's scan, the separate window that presses buttons, tabs and menus, and the screen reader's read-through. The issue report plays them one after another as **Video of the whole run**, with a list of parts and chapters to jump to.

- **Captions** show what the screen reader said at each step, and **chapters** mark each step (a page scan has a chapter for each phase: markup, Tab order, keyboard checks, skip link, zoom). Both are embedded in the report and also saved as `.vtt` files beside the video.
- **In the report**, the video plays with captions, and a list of every step has a time button. Each finding and each journey step has a **Watch at 0:12** button that plays the video from that moment.
- **Size.** Videos are the largest files a run makes: at the default medium size, a minute of video is about 1 MB. Choose the size, frame rate, and quality with the variables in [Settings](#settings). The video is a WebM file beside the report; keep them together.
- **Private pages.** With `--private-evidence` or a signed-in session no video is recorded, and the report says so. With `--redact-screenshots` the video is blurred, as the screenshots are pixelated.
- **In CI**, every audited run is recorded at medium size by default and uploaded with the reports; the merged report per reader has the videos beside it. Change it with the `A11Y_VIDEO` variables, or when you start the workflow by hand.

## Faster runs on CI

- **Listening stops when speech does.** Each step waits only until the screen reader has spoken and then been quiet for `--quiet-ms` (default 1500 ms, 2000 ms for status messages), not for a fixed time. `--quiet-ms 0` waits the full time.
- **Pull requests audit only what they can affect.** A change to one journey file or page runs only the cases that use it; a change to the auditor itself, its packages, or CI runs everything. The nightly run audits everything.
- **Sharding.** The suite is split across machines with `npm run suite -- --shard 1/2`. CI runs VoiceOver on two macOS machines and NVDA on two Windows machines by default, never two readers on one machine, because their speech would mix. Change the counts with the variables above, locally as environment variables or in GitHub under Settings, Variables, or when you start the workflow by hand. The shards are merged into one report per reader.

## How accuracy is guarded

So that nobody has to test these features by hand, CI fails when any of these slips:

- **The practice site.** `npm run selftest` scans `fixtures/practice`, where each page has a planted bug (a missing label, a focus trap, a silent toast, a broken skip link, links called "Read more", an order that flips at 320 pixels, and more). Every bug must be caught, the clean pages must stay clean, and where a page names a fix the right suggested fix must come with the finding ("Right fix suggested for N of M"), on Linux, macOS, and Windows.
- **ARIA-AT accuracy.** A full accuracy run must stay at or above `accuracy-thresholds.json`: the best measured scores for NVDA and VoiceOver in Chrome, and just below 98.9% for VoiceOver in Safari and in WebKit, which scored that on every run once Safari pressed Option+Tab.
- **The AI reviewers.** Five seeded diffs with known bugs (`test/review-calibration`) must be caught by the judges at the rate in `A11Y_REVIEW_MIN_CATCH`.
- **Unit tests and fixture runs** on every push, with real VoiceOver and NVDA on the sample journey.

A person spot-checking a real site now and then is still worth it; nothing here depends on one.

## More checks

- **Focus order baseline.** `npm run audit -- --baseline baselines/list.json` saves the order focus moved the first time and flags later runs where another element took focus or one moved far. `--update-baseline` accepts a change. In CI, baselines are kept per branch and fall back to main.
- **NVDA and VoiceOver compared.** `node src/compare-readers.ts voiceover.json nvda.json` (or two `suite.json` files) lines the runs up step by step and flags steps where one reader conveyed the name, role, state, or message and the other did not. CI does this after every full run.
- **Trend.** `npm run suite -- --history results/history.json` keeps each run's pass rate and findings, and the report draws a small chart per journey. CI keeps the history between runs.
- **Screen reader lists.** Discovery builds the headings, links, form fields, and landmarks lists that VoiceOver's rotor and NVDA's elements list show, puts them in the report, and flags links that cannot be told apart.
- **Skip links, reflow, and silent messages.** Discovery checks that a skip link really moves focus, that focus order still follows the screen at 200% zoom and at 320 pixels, and that a message shown after a click, such as a toast, is in a live region.

## Research checks

These came from asking what a careful tester does that scripted checks usually miss. Each has a planted bug on the practice site, so CI shows it still works.

- **Keyboard explorer.** `--explore 200` on `discover` or `auto` presses keys in a random order after the scan, the way a curious person would: Tab, Enter on controls it has not tried, Escape whenever something is open. After every key it checks that an opened dialog took focus, that focus came back to what opened it, that Escape closed what was open, and that focus never vanished. No AI: the same `--explore-seed` replays the same keys, and each finding lists the keys that led to it. Nothing leaves the page: form posts and links to other pages are blocked.
- **Accessibility tree snapshots.** `--aria-baseline file.yml` on `discover` (or `--aria-baselines folder` on `auto`) saves the page's accessibility tree, the roles, names, and states a screen reader gets, and lists every line that changes on later runs. `--update-aria-baseline` accepts a change. The practice pages' trees are committed in `fixtures/practice/snapshots`.
- **Virtual screen reader on every pull request.** `--reader virtual` runs the journeys and the ARIA-AT tests with Guidepup's virtual screen reader in a plain browser on Linux, so every pull request gets speech checks in a few minutes. Real VoiceOver and NVDA still run on macOS and Windows. `node src/compare-readers.ts virtual.json voiceover.json` lines a virtual run up with a real one, step by step, to show where they differ, and CI does this for the virtual runs.
- **W3C ACT rules test cases.** `node src/act-gate.ts` runs the auditor's own rules on the official ACT test cases: failing examples must be flagged and passing ones left alone. The scores per rule must stay at or above `act-thresholds.json`, which holds the scores measured on Dec 19, 2026: every failing example caught for visible focus (oj04fd) and label in name (2ee8b8), two of three for skip links, three of five for keyboard traps, and four of six for links with the same name. The trap rule caught none of the three standard-navigation examples (a1b64e) and the shortcut rule none of two (ffbc54), so those two only guard against new false alarms for now.
- **Changes nobody hears.** After a control is pressed, text that changed on screen (a count, a total, a status word) must be in a live region, or a screen reader user never learns of it (`sr-change-silent`).
- **A reason on every verdict, and waivers.** Every finding says why it got its result. A finding you have decided to accept goes in `a11y-waivers.json` with a reason, an owner, and an end date; it then shows as Waived instead of failing, and comes back when the date passes. Only failures and advisories can be waived, and a waiver without an end date written as YYYY-MM-DD stops the run with an error.

```json
{ "waivers": [ { "rule": "color-contrast", "selector": "#legacy-footer", "reason": "Footer is replaced in March", "owner": "web team", "expires": "2027-03-31" } ] }
```

- **Shared parts reported once.** A finding inside the site header, footer, navigation, or a named form says so, and `auto` groups the pages that share it, so it is fixed once.
- **High contrast mode.** Focus is checked again with Windows high contrast (forced colors) turned on. A focus style made only of a shadow or a background colour disappears there (`kb-no-indicator-forced-colors`).

## Forms, sign-in, languages, and documents

- **Form errors.** Discovery with `--interact --submit-empty-forms` sends each form empty and checks that every field showing an error is marked invalid and linked to its message (`sr-error-not-associated`), as well as that the message is announced.
- **States after a press.** A control that changes its look when pressed (a class such as `active` or `selected`) must change an ARIA state too (`sr-state-not-updated`).
- **Single-page apps.** A link that changes the address without loading a page must move focus to the new content or announce it (`sr-route-focus`).
- **Voice Control names.** A name that contains the visible label passes WCAG, but Voice Control on a Mac, iPhone, or iPad works best when the name starts with the label. A name that has the label somewhere else is listed as an advisory (`sr-voice-control-name`).
- **Languages and direction.** An accessible name in another script with no `lang` (`sr-language-name`), and right-to-left text laid out left to right (`sr-direction`), join the existing checks for passages in another language.
- **Signing in (WCAG 3.3.8).** Pasting into password and code fields must work (`sr-paste-blocked`), sign-in fields should say what they are with `autocomplete` (`sr-autocomplete-missing`), and a sum or copy-the-characters test needs another way past it (`sr-cognitive-test`).
- **Linked PDFs.** If the free [veraPDF](https://verapdf.org) command line tool is installed (or `A11Y_VERAPDF` points to it), up to three same-site PDFs linked from each page are checked against PDF/UA (`pdf-not-accessible`). Without it, the report says the PDFs were not checked.

## What is covered, and AI checks for the rest

[docs/coverage.md](docs/coverage.md) lists all 55 WCAG 2.2 level A and AA success criteria and says, for each one, whether the auditor decides it fully, partly, or not at all, and which rules check it. It is generated from the rule tables by `node src/coverage-map.ts`, a unit test fails if it is out of date, and every HTML report ends with the same map. A criterion with no finding is not a pass unless it is fully automated.

Some checkpoints need judgment: whether alt text describes its image, whether a link or button says where it goes in its context, whether a heading describes its section, and whether a label says what to enter. `--ai-judgment` on `discover` or `auto` asks a model about each one:

```sh
npm run discover -- --url https://example.com --ai-judgment                      # auto-detects a CLI or Ollama
A11Y_AI_PROVIDER=ollama A11Y_AI_MODEL=qwen2.5:7b A11Y_VISION_MODEL=qwen2.5vl:3b npm run discover -- --url https://example.com --ai-judgment
```

- Its findings are marked **AI finding**, say how sure the model was, and give its evidence. They are advisory and never change a verdict.
- Images go to a vision model (`A11Y_VISION_MODEL`) with a screenshot of the image; text items go to the text model, several at a time.
- **How far to trust each check is measured.** `node src/judgment-agreement.ts --act <path>` runs each check on W3C ACT test cases for the same question and on the labeled pages in `fixtures/judgment`, and reports its agreement with the expert verdicts. Only a check that agrees on at least 95% of cases (and on at least 8) counts as automated; the rest are marked "AI-assisted, needs review". The last measured numbers live in `ai-agreement.json`, which the coverage map and the reports read, and the weekly AI judgment workflow fails if a check marked automated falls below the bar.

## Multi-model review of pull requests

Every pull request gets a review from several AI models (`.github/workflows/ai-pr-review.yml`). Each model reads the changed code in parts and lists real problems with a line and a fix. Findings that two or more models raise near the same line come first; findings from one model are listed for a person to judge. They are posted as one review on the pull request. By default two open models run in Ollama on the runner (`qwen2.5-coder:7b` and `llama3.1:8b`), so no key is needed. To change them, set the repository variable `A11Y_REVIEW_MODELS`, for example `ollama:qwen2.5-coder:7b,gemini:gemini-2.5-flash,groq:llama-3.3-70b-versatile`, with the matching secrets. Locally, `A11Y_REVIEW_MODELS=cli:claude,ollama:qwen2.5-coder:7b node src/pr-review.ts --base origin/main` prints the same review. The review never blocks a merge.

## Let an agent run the audit

```bash
npm run agent -- /work/interviews
```

The AI explorer audits up to 5 pages of the site with VoiceOver (Mac), NVDA (Windows) or the virtual reader: an AI model chooses which menus, dialogs, tabs, fields and widgets to open on each page and which pages to visit, and the scripted picks press one of each kind of control it leaves. What opens is scanned and listened to, then closed again. A page that hangs, crashes or runs out of time does not stop the run, and when the model does not answer, the scripted picks carry on. The verdicts still come from the scripted checks, controls such as Delete or Submit are never pressed, passwords and personal fields are never typed into, and nothing is sent. It saves the report, `results.json` and `explorer.json` (what was tested and who chose it) in `results/agent/`. With no model it runs a fixed one-page explorer instead. `auto`, `audit`, `discover` and `reading-order` write `results.json` too, for programs and assistants to read.

To tell the auditor what your app is, what each page is for and what never to open or press, copy `a11y-context.example.json` to `a11y-context.json` and fill it in. The agent plans from it, auto skips what it names, and `results.json` gives each page its purpose. Both are in the [agent-first guide](docs/13-agent-first.md).

## Command line, MCP server, and GitHub Action

The same auditor has three front doors, and all three give the same results:

```bash
# Command line, from GitHub until the package is on npm
npx --yes github:sumanthtps/deque-a11y-auditor discover --url https://example.com

# MCP server, so an AI assistant can run audits (here added to Claude Code)
claude mcp add a11y-auditor -- npx --yes github:sumanthtps/deque-a11y-auditor mcp
```

```yaml
# GitHub Action, in any repository's workflow
- uses: sumanthtps/deque-a11y-auditor@main
  with:
    command: discover
    url: https://staging.example.com
```

The MCP server offers 25 tools: audit a page, run a test case with VoiceOver, NVDA, the virtual reader, or browser only, read a page start to end, compare two runs, check the sign-in settings, list findings, explain a rule, list runs, run the self-test, read a run's `results.json`, read the app context, and a live session in which the assistant itself presses, types, listens and scans, step by step ([agent-first guide](docs/13-agent-first.md)). The three that open a page can sign in as the interviewer or the candidate, with credentials taken only from the server's environment variables. The Action runs on Linux, macOS (VoiceOver), and Windows (NVDA) and uploads the report. Inputs, outputs, assistant setup, and safety limits are in the [command line, MCP, and Action guide](docs/12-cli-mcp-action.md).

## Slide decks

- [A short demo](docs/slides/demo.html): what the auditor does, organised by its three stages.
- [The deep dive](docs/slides/deep-dive.html): every decision, test, measurement, gate, setting, and limitation.

Open either file in a browser and move with the arrow keys or the Previous and Next buttons.

## All the guides

1. [Install and configure the screen readers](docs/01-setup.md)
2. [Author a journey with or without AI](docs/02-authoring.md)
3. [Run the audit on a fixture or staging site](docs/03-running-audits.md)
4. [Sign in as interviewer or candidate, and switch roles in one journey](docs/04-roles-and-auth.md)
5. [Read and export HTML, Excel, and JSON reports](docs/05-reports-and-exports.md)
6. [Run in CI and troubleshoot](docs/06-ci-and-troubleshooting.md)
7. [Discover additional violations on a site](docs/07-discovery.md)
8. [Understand evidence and scope](docs/08-audit-evidence.md)
9. [Measure accuracy and use the AI checks](docs/11-accuracy-and-ai.md)
10. [Use the command line tool, the MCP server, and the GitHub Action](docs/12-cli-mcp-action.md)
11. [Let an agent run the audit, read results.json, and tell the auditor about your app](docs/13-agent-first.md)
12. [Audit an Electron desktop app](docs/14-electron-apps.md)

To test a whole site without writing test files, use the [automatic mode](docs/10-automatic-mode.md).

[How each feature is implemented](docs/features/README.md) has one file per area (screen reader runs, focus and order, page checks, AI, reports, CI and ways to run it), with how each feature works, what it uses, its limits, and possible improvements.

The [testing guides](docs/guides/README.md) explain what to test, how to test it, and how to fix it. They include the [architecture](docs/guides/architecture.md).

The project tests explicit expectations for the three checkpoints and the states the plan reaches. A full accessibility audit also requires coverage of other states and checkpoints and human judgment where applicable.
