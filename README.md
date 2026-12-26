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

Then it prints what will happen, runs the automatic mode (`npm run auto`), and opens the report, `results/auto/index.html`, in your browser. Run `npm start` again at any time; once everything is in place it asks nothing.

Only test sites you own or have permission to test.

If something does not work, run `npm run doctor`. It checks Node, the browser, the screen reader setup and `.env` without running anything, and says what to fix. [Run in CI and troubleshoot](docs/06-ci-and-troubleshooting.md) covers the rest.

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

The run then signs in as the interviewer (email page, then password page) before it starts. Every other choice is a line in `.env` too, such as `A11Y_ROLE=signed-out`, `A11Y_SCREEN_READER=off` or `A11Y_MAX_PAGES=5`: [automatic mode](docs/10-automatic-mode.md) lists them all. `npm run doctor` checks the setup without running anything, and `npm run doctor -- --sign-in` also tries the sign-in.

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

- **HTML report**: each step of the journey with a screenshot of the focused element, framed green for a pass and red for a failure; what the screen reader said; the focus order map; findings grouped by checkpoint; and, when turned on, a [video of the run](docs/13-settings-and-more-checks.md#video-of-each-run) with captions.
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

## Settings and more checks

Every setting, the optional AI checks, the focus order map and vision check, video, faster CI runs, how accuracy is guarded, and the other checks are in [settings and more checks](docs/13-settings-and-more-checks.md).

## Command line, MCP server, and GitHub Action

The same auditor has three front doors, and all three give the same results:

```bash
# Command line, from GitHub until the package is on npm (--allow-git=all is needed on npm 12 and harmless before it)
npx --yes --allow-git=all github:sumanthtps/deque-a11y-auditor discover --url https://example.com

# MCP server, so an AI assistant can run audits (here added to Claude Code)
claude mcp add a11y-auditor -- npx --yes --allow-git=all github:sumanthtps/deque-a11y-auditor mcp
```

```yaml
# GitHub Action, in any repository's workflow
- uses: sumanthtps/deque-a11y-auditor@main
  with:
    command: discover
    url: https://staging.example.com
```

The MCP server offers nine tools: audit a page, run a test case with VoiceOver, NVDA, the virtual reader, or browser only, read a page start to end, compare two runs, check the sign-in settings, list findings, explain a rule, list runs, and run the self-test. The three that open a page can sign in as the interviewer or the candidate, with credentials taken only from the server's environment variables. The Action runs on Linux, macOS (VoiceOver), and Windows (NVDA) and uploads the report. Inputs, outputs, assistant setup, and safety limits are in the [command line, MCP, and Action guide](docs/12-cli-mcp-action.md).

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
11. [Settings, AI checks, video, CI speed, and the other checks](docs/13-settings-and-more-checks.md)
12. [Audit an Electron desktop app](docs/14-electron-apps.md)

To test a whole site without writing test files, use the [automatic mode](docs/10-automatic-mode.md).

[How each feature is implemented](docs/features/README.md) has one file per area (screen reader runs, focus and order, page checks, AI, reports, CI and ways to run it), with how each feature works, what it uses, its limits, and possible improvements.

The [testing guides](docs/guides/README.md) explain what to test, how to test it, and how to fix it. They include the [architecture](docs/guides/architecture.md).

The project tests explicit expectations for the three checkpoints and the states the plan reaches. A full accessibility audit also requires coverage of other states and checkpoints and human judgment where applicable.
