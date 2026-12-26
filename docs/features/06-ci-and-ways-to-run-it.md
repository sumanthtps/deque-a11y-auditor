# CI and ways to run it

How CI decides what to audit and on how many machines, how the auditor tests itself, the AI review on pull requests, and the three front doors: the command line tool, the MCP server, and the reusable GitHub Action.

Back to the [feature index](README.md).

## 1. Changed-only audits on pull requests, plus a nightly sweep

**What it does.** A pull request audits only the cases its changes can affect. A push to `main`, the nightly run, and a manual run audit everything.

**How it is implemented**

- The `plan` job of `.github/workflows/deque-accessibility.yml` checks out the full history. On a pull request it fetches the base branch and runs `node src/changed-cases.ts --base origin/<base>`, which prints `cases=…` and `count=…` into the job outputs. Otherwise it sets `cases=all`.
- `changedCases()` reads `git diff --name-only base...HEAD` and decides:
  - Any change to `src/`, `test/`, `package.json`, `package-lock.json`, `.github/`, or the suite file itself runs **all** cases ("when in doubt, test more").
  - Markdown, text, and `docs/` changes are ignored.
  - A changed case plan, its signed-in session file, or a fixture page named in a plan picks that case.
  - A changed file it cannot map runs all cases, except practice pages, which the self-test covers.
- The `native`, `virtual`, and `silent` jobs pass `--cases` to `npm run suite`; when nothing is picked they are skipped.
- The nightly sweep is the workflow's `schedule` at 01:41 UTC every day, which audits every case on every reader. The accuracy, AI judgment, and AI reviewer calibration workflows run weekly on Mondays.

**What it uses.** Git, GitHub Actions job outputs.

**Limitations**

- The mapping is file based. A change to a shared stylesheet or script that a case's page loads, but whose name is not in the plan, falls into "cannot map" and runs everything, which is safe but slow.
- With only two cases in `cases/suite.json` today, the saving is small; it matters once real journeys are added.
- A docs-only pull request skips the case audits entirely, which is intended.

**Possible improvements**

- Record which files each case's page actually loaded (from Playwright's request log) and map changes to cases from that.
- Let a pull request label force a full run.

## 2. Sharding, with machine counts set in config

**What it does.** Splits the suite across several machines: VoiceOver audits across macOS machines, NVDA audits across Windows machines, and browser-only audits across Linux machines, with one screen reader per machine.

**How it is implemented**

- `shardMatrix()` in `src/shard.ts` reads `MAC_SR_SHARDS` (default 2), `WINDOWS_SR_SHARDS` (default 2), and `SILENT_SHARDS` (default `auto`: one per case, at most 4), capped at 8, 8, and 16 and never more than the number of cases. The `plan` job prints the matrices as JSON, and the `native` and `silent` jobs use them with `fromJSON`.
- The values come from the manual run inputs, then repository variables, then the defaults.
- `inShard()` gives shard `i/n` every n-th case starting at the i-th (round robin), via `npm run suite -- --shard i/n`.
- Each machine uploads its reports; the `merge` job joins them into one report per reader with `src/merge-reports.ts`, merges focus order baselines, and keeps the trend history.
- Never two readers on one machine, because their speech would mix.

**What it uses.** GitHub Actions matrices, artifacts, and the Actions cache.

**Limitations**

- Round robin ignores how long each case takes, so one slow case can make one machine the bottleneck.
- macOS and Windows runners are slower to start and more expensive than Linux ones, so more shards is not always faster.
- The verification checks (`verify:native`) run only on the first machine of each reader.

**Possible improvements**

- Balance shards by each case's last measured duration, saved with the history.
- Run `verify:native` on its own machine in parallel with the suite shards.

## 3. Practice site with planted bugs as a self-test

**What it does.** Tests the auditor itself. `fixtures/practice` has 25 pages: 23 with planted bugs (a missing label, a focus trap, a silent toast, a broken skip link, "Read more" links, an order that flips at 320 px, a single-page route change, and more) and 2 clean pages. Every bug must be caught and the clean pages must stay clean.

**How it is implemented**

- `src/selftest.ts` serves the folder locally with `serveFolder()`, scans each page with the same `scanState()` that `discover` uses, and `grade()` compares the findings with `fixtures/practice/manifest.json`. A page passes when each expected group of rules fired (optionally only from a named tool, such as the keyboard explorer); a clean page passes only with no failure or Needs review finding. Where the manifest names a fix, it also checks the right suggested fix came with the finding.
- It prints the catch rate, false positives, and "Right fix suggested for N of M", and exits non-zero on any miss.
- CI: the `selftest` job runs it on `ubuntu-latest`, `macos-15`, and `windows-2025`. The Action's own test and the MCP `selftest` tool run it too.
- **Inside Electron.** `npm run selftest -- --electron fixtures/electron-practice` opens each practice page in an Electron app's window in place of a browser tab (`electronBrowser()` in `src/electron.ts` starts the app afresh for each browser context), and the same job runs it on all three systems. The committed tree snapshots are skipped there, because they are Playwright Chromium's. See [Audit an Electron desktop app](../14-electron-apps.md).
- The practice pages' accessibility trees are committed in `fixtures/practice/snapshots` for the tree snapshot check.

**What it uses.** Playwright with Chromium, a local static server.

**Limitations**

- The pages were written alongside the rules, so passing proves the rules still work, not that they generalise. The guides note that each new real site exposed mistakes the fixtures hid.
- Only two clean pages, so false alarms on rich, correct pages are under-tested.
- It runs browser-only; it does not test the real readers.

**Possible improvements**

- Add more clean pages copied from well-built public sites (with permission) to measure false alarms.
- Add a practice journey for the real readers, with planted speech bugs, to the native jobs.

## 4. Strict AI review on each pull request

**What it does.** Reviews every pull request's diff with several AI models and posts one review: findings that two or more models raise near the same line come first, and findings from one model are listed for a person to judge. A calibration job checks that the reviewers still catch known bugs.

**How it is implemented**

- `src/pr-review.ts`: `diffChunks()` splits the diff of `src/`, `test/`, and `.github/` into chunks of up to 160 lines with new-file line numbers, the ones with the most new code first, up to `A11Y_REVIEW_MAX_CHUNKS` (12). Each model in `A11Y_REVIEW_MODELS` reviews each chunk with a strict prompt: only real bugs, wrong logic, unhandled errors, security problems, races, and tests that do not test what they claim; no style or naming. Answers are validated against a schema (file, line, severity, problem, fix).
- `mergeFindings()` counts findings from different models in the same file within four lines as one. `reviewMarkdown()` lists agreed findings first. With `--post`, they are posted as one pull request review with comments on their lines.
- `.github/workflows/ai-pr-review.yml` runs it on every pull request from this repository (not from forks), with two open models in Ollama on the runner by default (`qwen2.5-coder:7b`, `llama3.1:8b`). It has `pull-requests: write` permission only for posting and is `continue-on-error`.
- **Calibration.** `.github/workflows/ai-review-calibration.yml` runs `node src/pr-review.ts --calibrate test/review-calibration` on five seeded diffs with known bugs (assignment in a condition, an inverted check, a missing `await`, an off-by-one, a shell injection). `calibrationScore()` counts a catch when a model flags the right file within four lines, and the job fails below `A11Y_REVIEW_MIN_CATCH` (default 0.6).

**What it uses.** The model plumbing in `src/ai-models.ts`, Ollama, the GitHub REST API for posting.

**Note on the wording in the feature list.** "Strict" describes the prompt. The review **never blocks a merge**: the job is `continue-on-error`, and a person decides what to act on. Only the calibration job can fail.

**Limitations**

- Small open models produce false alarms and miss subtle bugs; 12 chunks may not cover a large pull request.
- Only `src/`, `test/`, and `.github/` are reviewed, not docs, cases, or fixtures.
- Pull requests from forks are not reviewed, because they cannot be given write permission safely.
- Five seeded bugs is a small calibration set.

**Possible improvements**

- Add more seeded bugs to the calibration set, including accessibility-specific mistakes (wrong ARIA, a missed focus restore).
- Add a hosted model as an optional third judge behind a secret.
- Track each model's precision over time from which comments were resolved as valid.

## 5. MCP server (9 tools), npm CLI and reusable GitHub Action

**What it does.** Three front doors to the same auditor, all giving the same results: a command line tool, an MCP server so an AI assistant can run audits, and a GitHub Action for any repository's workflow.

**How it is implemented**

- **Command line.** `src/cli.ts` (the `deque-a11y-auditor` and `a11y-auditor` binaries in `package.json`) maps commands to scripts: `audit`, `suite`, `discover`, `auto`, `reading-order`, `selftest`, `report`, `compare`, `plan`, `auth`, `sign-in`, `aria-at`, `ai-review`, `vision`, `mcp`, plus `doctor`, which checks Node, the browser, and the screen readers without launching them. Each command runs its own script in a child process, so options, output, and exit codes stay exactly as documented.
- **MCP server.** `src/mcp-server.ts` uses `@modelcontextprotocol/sdk` over stdio and registers nine tools: `audit_page`, `run_test_case` (browser-only, virtual, VoiceOver, or NVDA), `reading_order`, `compare_runs` (new, fixed, and still-open findings between two runs; see the [reports file](05-reports.md#7-compare-two-runs-new-fixed-and-still-open)), `sign_in_status`, `list_findings`, `explain_rule`, `list_runs`, and `selftest`. Every run is a child process with the same scripts as the command line, queued one at a time, with a time limit (`A11Y_MCP_TIMEOUT_MS`, default 15 minutes) and progress updates. The three run tools are marked `readOnlyHint: false`, because they can sign in and submit a form; the others are read-only.
- **MCP sign-in.** `audit_page`, `run_test_case`, and `reading_order` take `role` (`interviewer` or `candidate`); `audit_page` and `reading_order` also take `landing_ready` (required with `role`) and `masked_evidence`, and `run_test_case` takes `ready`. The server passes `--role`, `--sign-in`, and `--landing-ready` to the same scripts, so the sign-in is `src/sign-in.ts`, reading `HR_INTERVIEWER_EMAIL`, `HR_INTERVIEWER_PASSWORD`, `HR_CANDIDATE_NAME`, and `HR_CANDIDATE_EMAIL` from the server's own environment, which the child inherits. No tool input takes a credential (a unit test checks the schemas). `missingFor()` names any missing variable before a run starts, a case with a `roles` list is checked for the variables its roles need, `signInStatus()` reports each variable as set or not without its value, and `hideSecrets()` replaces any credential value in a run's output or an error with the variable's name. With `BASE_URL` set, `checkUrl()` accepts a path.
- **MCP safety.** Only `http` and `https` pages are audited. Local and private addresses, including disguised forms such as `[::ffff:127.0.0.1]` and cloud metadata names, are refused unless `A11Y_MCP_ALLOW_LOCAL=1`, because an assistant can be steered by what it reads on a page. Case files are read only from the working folder; a server started in the root or home folder gets none unless `A11Y_MCP_WORKSPACE` names one.
- **GitHub Action.** `action.yml` is a composite action: it sets up Node, runs `npm ci` in the action's folder, installs Chromium, runs `npx guidepup setup --ci` (three tries) and installs NVDA on Windows when `reader: native`, then runs the chosen command with `output`, `video`, and extra `args`, sets outputs, uploads the report folder as an artifact, and fails the step on findings when `fail-on-findings` is true.
- **Tests.** `.github/workflows/interfaces.yml` runs the CLI, an installed-package run as `npx` does it, and the MCP server as an assistant uses it, on Linux, macOS, and Windows (`test/verify-mcp.ts` also compares two runs both ways, signs in as the interviewer and the candidate on the practice pages, runs the two-role journey, and checks that no answer or saved file holds a practice credential); has the MCP server drive real VoiceOver on macOS and NVDA on Windows (`test/verify-mcp.ts --native`); and uses the Action itself to run the self-test, scan a page with a planted bug, and run a case, then checks the Action's outputs.

**What it uses.** `@modelcontextprotocol/sdk` 1.32, `zod`, GitHub composite actions.

**Note on the wording in the feature list.** It is **not on npm yet**. `package.json` is `"private": true`, so today the CLI runs from GitHub: `npx --yes --allow-git=all github:sumanthtps/deque-a11y-auditor <command>`. Publishing needs an npm account and a version, which is waiting for a decision. The Action is used as `sumanthtps/deque-a11y-auditor@main`; there is no release tag yet.

**Limitations**

- Without an npm release and a version tag, users get whatever is on `main`, so a change there reaches every user at once.
- The MCP server runs one audit at a time.
- A public host name that resolves to a private address is not caught by the MCP address check, so the server should not run on machines that can reach sensitive internal sites.
- `reading_order` and native runs take over the computer's speech while they run.
- MCP sign-in has the same limits as the command line's: no two-step codes, single sign-on, or CAPTCHA, and it has been tested on the practice pages, not yet on real HackerRank.
- The Action's `args` input does not support quotes.

**Possible improvements**

- Publish to npm and tag `v1`, so users can pin a version (`@v1`).
- Resolve host names and check the resolved address in the MCP server, to close the private-address gap.
- Add an MCP tool to file findings as GitHub issues, as first sketched in the design.
- Let the MCP server run browser-only audits in parallel while keeping speech runs one at a time.

## 6. Electron desktop apps

**What it does.** Runs the automatic mode and the screen reader pass on an Electron app's first window: `npm run auto -- --electron <app folder>`, `npm run reading-order -- --electron <app folder>`, or `A11Y_ELECTRON_APP` / `A11Y_ELECTRON_EXECUTABLE` in `.env`.

**How it is implemented**

- `src/electron.ts`: `electronSetting()` reads the option and settings and finds the electron binary the app depends on (or the auditor's own). `launchElectron()` starts the app with Playwright's `_electron.launch()` and an empty `--user-data-dir` in a temporary folder, waits for its first window, and removes the profile on close. `electronBrowser()` returns an object with the Browser methods the auditor calls: each `newContext()` starts a fresh copy of the app, whose `newPage()` is the app's first window and whose `close()` quits that copy, so the scan, the presses, and the screen reader each start from a clean app, as each site page gets its own context.
- `src/auto.ts` takes the first window's address as the page, skips the crawl and sign-in, names the run and the report after the window's title, and adds a note on what was untested. `readThrough()` in `src/reading-order.ts` reads the app's window, and its check that the reader stays on the window accepts "Electron" or the packaged app's name (`frontAppPattern()`).
- `keyboardPass()` in `src/keyboard.ts` takes `wraps`: in an app window Tab goes from the last control back to the first, so a window with one control is not a keyboard trap.

**What it uses.** Playwright's Electron support (experimental, Electron 32 and later); `electron` 45.8.2 as a development dependency for the practice app.

**Limitations**

- One window only. Other windows, native menus, the menu bar, operating system dialogs, and the tray are untested.
- No sign-in, roles, or saved sessions.
- A packaged app built with the `EnableNodeCliInspectArguments` fuse off may refuse automation.
- Not yet in the MCP server or the GitHub Action inputs.

**Possible improvements**

- Test every window the app opens, and the app menu through Playwright's `ElectronApplication.evaluate()`.
- An `electron` input for the Action and an `electron_app` field for the MCP run tools.
- Native Mac and Windows apps, through the macOS accessibility API and Windows UI Automation.
