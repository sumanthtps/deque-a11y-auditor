# Screen reader runs

How the auditor gets real speech out of VoiceOver and NVDA, the faster simulated lane, how its accuracy is measured against people, and how it decides when a screen reader has finished talking.

Back to the [feature index](README.md).

## 1. Real VoiceOver on Mac and NVDA on Windows in CI

**What it does.** A journey (a test case file such as `cases/candidates.json`) is pressed through key by key in Chromium while a real screen reader runs on the same desktop. What the reader says at each step is captured and checked against the expected name, role, state, and status message.

**How it is implemented**

- `createAuditSession()` in `src/audit.mjs` launches a headed Chromium with Playwright and asks `createReader()` in `src/screen-readers.mjs` for a reader for the current platform.
- **VoiceOver, default driver (AppleScript).** `appleScriptVoiceOver()` starts `VoiceOver.app` with `open -a`, waits up to 25 seconds until `osascript` can read `content of last phrase`, and stops only the VoiceOver process it started. VoiceOver has no speech event stream, so `spokenPhraseLog()` samples the last phrase and keeps each new one. The VoiceOver cursor is moved with `tell vo cursor to move right`, and its text and screen box are read in one AppleScript call (`cursorItem()`), which is what lets the reading-order check compare speech with layout.
- **VoiceOver, optional driver (Guidepup).** `--mac-driver guidepup` uses `@guidepup/guidepup` instead, which adds heading and landmark jumps that the AppleScript dictionary lacks.
- **NVDA.** On Windows the reader is always Guidepup's `nvda`, which gets speech as event batches. Guidepup joins one action's phrases with ". ", so `splitBatches()` keeps each part and the whole batch, and a match never spans two announcements.
- **Speech probe before every run.** `verifyCapture()` opens a tiny page with three uniquely worded buttons, presses Tab, and fails the run with a clear error if the reader does not announce the focused probe. A broken capture is reported as a runner error, not as an accessibility failure.
- **Key presses.** With the AppleScript VoiceOver driver, keys go to the page through Playwright (`page.keyboard.press`), which moves the browser's accessibility focus as a real key would. With Guidepup (NVDA, or VoiceOver with `--mac-driver guidepup`), keys go through `reader.press` as real input.
- **In CI**, the `native` job of `.github/workflows/deque-accessibility.yml` runs on `macos-15` and `windows-2025`. It runs `npx guidepup setup --ci` (three tries, because the macOS runner sometimes refuses the first attempt at its settings), installs NVDA with `npx guidepup install nvda` on Windows, runs `npm run verify:native` on the first machine of each reader (the sample journey with its deliberate failures, a read-through, and a video check), and then that machine's share of the suite with `npm run suite -- --shard`.

**What it uses.** Playwright 1.66 with Chromium, `@guidepup/guidepup` 0.41, `@guidepup/setup` 0.30, macOS `osascript`, GitHub-hosted macOS and Windows runners.

**Measured.** The latest `main` run of the audit workflow (Dec 20, 2026, after PR #8) passed on both readers. Speech accuracy is in section 3.

**Limitations**

- **The CI suite covers only the bundled sample.** `cases/suite.json` has two cases, and both run the candidate list in `fixtures/candidates.html`. Real sites are audited only when someone adds their own case files.
- **VoiceOver capture is sampling.** Reading only the last phrase every 125 ms can miss a short phrase spoken quickly, such as "Entering … table", or a group name spoken late (see [accuracy and limits](../guides/12-accuracy-and-limits.md)).
- **NVDA through Guidepup gives no screen positions.** NVDA read-throughs place each item on the page by its words (section 6), so only text that one element alone holds is compared with the layout; repeated or changed text is left out.
- **One reader per machine.** Two readers on one desktop would mix their speech, so speech runs cannot be parallelised on one runner.
- **Chromium, not Safari.** Most VoiceOver users browse with Safari. The suite uses Chromium; only the accuracy run drives Safari (section 3).
- **No JAWS**, by choice for now. Main frame focus only; focus inside iframes is not followed by the journey checks.
- The runner needs a live, unlocked desktop session. On macOS the default driver needs VoiceOver's AppleScript setting and Automation permission for the launcher to control VoiceOver; Accessibility permission is needed only for Safari runs and the Guidepup driver. Hosted runners can be flaky at setup, hence the retries.

**Possible improvements**

- Add real-site journeys to `cases/suite.json` (or a second suite) so the native jobs test more than the sample page.
- Run the suite in Safari on macOS as well, reusing `src/safari.mjs`, which the accuracy run already uses.
- Use Guidepup's VoiceOver driver to get an event log where it works, and keep AppleScript sampling as the fallback.
- Follow focus into same-origin iframes in the journey checks.
- Add JAWS on a self-hosted Windows runner if it is ever in scope.

## 2. Virtual screen reader lane

**What it does.** Runs the same journeys and ARIA-AT scenarios with a simulated screen reader in a headless browser on Linux, so every pull request gets speech checks in a few minutes without a Mac or Windows machine.

**How it is implemented**

- `virtualReader()` in `src/virtual-reader.mjs` wraps `@guidepup/virtual-screen-reader`, which predicts speech from the page's accessibility tree.
- The package's browser build is an ES module. `browserBundle()` rewrites its final `export { … }` into `window.__guidepupVirtual = { … }`, and the result is injected with `page.addScriptTag`, so nothing is loaded from the network.
- It exposes the same interface as a real reader (`clearSpokenPhraseLog`, `spokenPhraseLog`, `press`, `cursorNext`), so `audit.mjs` and `aria-at.mjs` need no special path; `--reader virtual` selects it.
- **Key presses.** The key goes to the real browser, so native controls behave normally. When focus stays on the same control (for example Space on a checkbox), the reader would read stale state, because it reads the `checked` attribute and rebuilds only on DOM mutations. `press()` copies the `checked` property to the attribute for the control and its radio group, nudges a mutation on `<body>`, and re-reads the item with `previous()` then `next()`.
- **In CI**, the `virtual` job runs the suite on `ubuntu-latest`. The `merge` job then runs `src/compare-readers.mjs` between the virtual run and each real reader's run, so the report shows where the prediction differs from real speech. The accuracy workflow also scores the virtual reader against ARIA-AT human results for both NVDA and VoiceOver wording.

**What it uses.** `@guidepup/virtual-screen-reader` 0.33, Playwright with headless Chromium.

**Limitations**

- It is a prediction from the accessibility tree, not a real reader. Each real reader has its own quirks (verbosity, group names, hints) that the simulator does not reproduce.
- No screen positions, so no layout comparison.
- The checkbox and radio work-around in `press()` only covers those two control types; other controls whose state changes as a DOM property without a mutation can read stale.
- The repository does not record a measured agreement figure for the virtual reader yet, so how far to trust it on its own is not documented.

**Possible improvements**

- Save the virtual reader's ARIA-AT agreement in the guides next to the real readers' numbers, and add a threshold for it in `accuracy-thresholds.json`.
- Extend the state sync to `aria-pressed`, `aria-expanded`, `select` value, and range inputs.
- Use the virtual lane as a pre-filter: run real readers only on cases where the virtual run fails or differs from the last real run.

## 3. W3C ARIA-AT accuracy checks, with an NVDA vs VoiceOver diff

These are two separate mechanisms that answer different questions.

### 3a. Accuracy against people (ARIA-AT)

**What it does.** Measures how closely the auditor's speech capture and phrase checks agree with what people heard and judged in the W3C ARIA-AT project, for every Tab and Shift+Tab scenario that has a final human result.

**How it is implemented** (`src/aria-at.mjs`)

- `loadPlans()` reads the ARIA-AT test plans from a checkout of `w3c/aria-at`, pinned in CI to `ARIA_AT_REF` so numbers stay comparable. `parseCsv()` reads the command and assertion CSVs, and `effectivePriorities()` applies ARIA-AT's per-command priority exceptions (must, should, may, excluded).
- `fetchReports()` gets the human results from the ARIA-AT GraphQL API (`https://aria-at.w3.org/api/graphql`), and `humanResults()` indexes the recorded output and each assertion's verdict by scenario.
- `serveFolder()` serves the test pages locally. `runScenario()` opens a page, clicks its setup button, clears the speech log, presses Tab or Shift+Tab through the real reader, and `listen()` collects speech until it has been quiet for a second (at most 6 seconds).
- Safari runs go through `runSafariScenario()` and `src/safari.mjs`: Safari is opened and scripted with AppleScript, and keys are sent through System Events, because Playwright's WebKit is not Safari and `safaridriver` stops its session when a real key is pressed. `prepareSafari()` turns on "Allow JavaScript from Apple Events" and turns off "Press Tab to highlight each item" first, and the run presses Option+Tab for Tab: with the setting on, Tab skipped links in open menus and agreement fell from 98.9% to 95.0%. A scenario that hears nothing is tried once more on a fresh page.
- Scoring: `recall()` is the share of human words also captured (VoiceOver hints such as "You are currently on…" are removed by `withoutHints()`), and `judgeAssertion()` decides each assertion with phrase rules (role words, state words, name text). It is applied to the human output and to the capture separately, so a bad judge and a bad capture can be told apart. `summarizeAccuracy()` and `markdownReport()` write the table; `belowThresholds()` fails the run below `accuracy-thresholds.json`.
- `--rejudge` re-scores a saved capture with the AI judge (`judgeWithAi()`), without a screen reader. CI does this in the `ai-judge` job with Ollama.
- CI: `.github/workflows/screen-reader-accuracy.yml` runs on pull requests that change `src/**` or the packages, every Monday, and on demand, on `macos-15` (VoiceOver, Chromium), `macos-26` (VoiceOver, Safari, matching ARIA-AT's own recordings, and VoiceOver, Playwright WebKit, the browser VoiceOver audits use), `windows-2025` (NVDA, Chromium), and Linux for the virtual reader.

**Measured** (Dec 20, 2026, accuracy run on pull request #12, must and should assertions only)

| Measure | NVDA, Chrome (91 scenarios) | VoiceOver, Chromium (83) | VoiceOver, Safari on macOS 26 (83) | VoiceOver, WebKit on macOS 26 (83, Dec 22) |
| --- | --- | --- | --- | --- |
| Human words also captured | 100% | 94.5% | 97.3% | 97.3% |
| Phrase checks agree with the person, on the human output | 100% of 315 | 98.6% of 281 | 98.6% of 281 | 98.6% of 281 |
| Phrase checks agree with the person, on the capture | 100% of 315 | 96.8% of 281 | 98.9% of 281 | 98.9% of 281 |
| Free AI judge agrees with the person, where the phrase checks also judged | 98.7% of 308 | 93.6% of 251 | 93.5% of 277 | not measured |
| Free AI judge agrees with the person, every assertion it judged | 96.7% of 334 | 89.1% of 265 | 88.8% of 294 | not measured |

The AI judge is Ollama `qwen2.5:7b`, and its figures move a few points between runs. VoiceOver in Safari used to vary from 95.0% to 98.9% between runs on the same 281 assertions, depending on whether Safari's "Press Tab to highlight each item" setting took effect. With Option+Tab it scored 98.9% in every run, and so did WebKit, so VoiceOver audits now run in WebKit.

**Limitations**

- Only Tab and Shift+Tab scenarios. Browse-mode, arrow-key, and VoiceOver cursor commands are not compared.
- Mode-switch and "can edit text" assertions are not judged by the phrase rules.
- Three VoiceOver assertions have human verdicts that contradict the human's own recorded output, which caps the possible agreement.
- In Chromium, VoiceOver omits some group names and says "collapsed" on menu buttons where Safari does not, so the Chromium score partly measures the browser. VoiceOver audits use WebKit for this reason; `--browser chromium` still runs them in Chromium.
- Depends on ARIA-AT's live API for human results; an API change breaks the run.

**Possible improvements**

- Add arrow-key and browse-mode (virtual cursor) scenarios, which is where many real bugs are.
- Cache the GraphQL results in the repository with the pinned ref, so a run does not depend on the API being up.
- Track the score per run as a history, like the report trend, to spot slow drift.

### 3b. NVDA vs VoiceOver diff

**What it does.** Lines up the same journey run on NVDA and on VoiceOver, step by step, and flags steps where one reader conveyed the name, role, state, value, or status message and the other did not. That usually points to ambiguous markup.

**How it is implemented.** `src/compare-readers.mjs`: `conveyed()` checks each 4.1.2.a (name, role, value) and 4.1.3.a (status message) check's announcements against the expected phrases with `containsPhrase()`, so each reader's own wording is accepted. `compareRuns()` pairs checks by checkpoint and step and lists the parts that differ. `crossReaderChecks()` turns them into `cross-reader-mismatch` findings, marked advisory. The CI `merge` job runs it after every full run, on the merged VoiceOver and NVDA reports, and again for the virtual reader against each real one.

**Limitations.** Compares only the two speech checkpoints, not focus order. A step is compared only when both readers captured something. Expected phrases come from the case file, so a difference outside them is not seen.

**Possible improvements.** Compare free-form speech with a normalised word diff as well, and add a short "likely cause" note per pattern (for example a role that only one reader maps).

## 4. Speech-settled waits

**What it does.** Each step listens only until the screen reader has spoken and then stayed quiet, instead of waiting a fixed time, so a step takes only as long as the reader talks.

**How it is implemented**

- `observe()` in `src/audit.mjs` polls the reader's phrase log every 125 ms and stops at the first of: the expected phrase matched, the timeout, or speech has started and then not changed for `quietMs`. It returns `settledEarly` when it stopped on silence without a match, which shows in the evidence.
- Defaults (`defaultTiming`): 1500 ms of quiet for a step, at least 2000 ms for a status-message step, a 6 s cap for speech (`--speech-ms`) and 9 s for status messages (`--status-ms`). `--quiet-ms 0` waits the full time.
- **Status messages** pass a `ready()` callback: a quiet stop counts only once the expected message is actually on the page (`statusOnPage()`), because a reader can say something else first, such as an echo or "Saving", and go quiet before the message appears. Speech heard after the message appears restarts the quiet timer.
- **Focus settles first.** `stableFocus()` in `src/focus.mjs` waits until the target has kept focus for `settleMs` (280 ms) within `focusMs` (2200 ms), so a step is not judged while focus is still moving.
- The ARIA-AT run has its own simpler `listen()` with 1 s of quiet and a 6 s cap.

**Limitations**

- A reader that pauses longer than the quiet time in the middle of one announcement gets cut off. The defaults were tuned on the CI runners, and slower machines may need a longer `--quiet-ms`.
- With VoiceOver sampling, "no change in the last phrase" is not the same as "silent": the same phrase spoken twice looks like silence.
- Fixed polling intervals (125 ms and 150 ms) bound how short a phrase can be and still be seen.

**Possible improvements**

- Learn the quiet time per reader and runner from earlier runs (for example the 95th percentile gap between phrases) instead of a fixed default.
- Use Guidepup's speech events where available so silence is observed, not inferred from sampling.
- Report how much time the early stops saved per run, to keep an eye on the trade-off.

## 5. Signed-in roles and journeys that switch roles

**What it does.** Signs HackerRank's two roles in from environment variables (the interviewer with an email page and a password page, the candidate with a name and an email), saves and reuses the interviewer's session, resolves every address from `BASE_URL`, and runs journeys that switch between the roles, one browser window each.

**How it is implemented**

- `targetUrl()` and `baseUrl()` in `src/files.mjs` turn a path into a full address from `BASE_URL`: a path starting with `/` from the site root, any other from `BASE_URL` as if it ended with `/`. `audit`, `discover`, `auto`, and `reading-order` use it for `--url`, and the last three fall back to `BASE_URL` with no `--url`.
- `src/sign-in.mjs`: `signInSettings()` reads the environment (`HR_INTERVIEWER_EMAIL`, `HR_INTERVIEWER_PASSWORD`, `HR_CANDIDATE_NAME`, `HR_CANDIDATE_EMAIL`, `CANDIDATE_URL`, and optional selector overrides). `interviewerSignIn()` fills `#input-email`, presses the form's submit button, waits for `#input-password`, fills it, submits, and waits for the password field to go (or for `HR_INTERVIEWER_READY`). `interviewerSession()` first opens the sign-in page with the saved `.auth/interviewer.json`; if no email or password field shows, it reuses it, otherwise it signs in again in a fresh context and writes the session with mode 0600. `candidateEntry()` finds the email field by type, `autocomplete`, `name`, `id`, or label, and the name field the same way, fills both, and submits. A missing variable is named in the error; values are never printed.
- `--sign-in` with `--role interviewer` or `candidate` calls `sessionForRole()` before the run and uses the saved session as `--storage-state`; on `audit` a candidate is entered in the audit's own window instead. A suite case takes `"signIn": true`. `npm run sign-in` does it on its own.
- **Journeys with roles.** `planSchema` in `src/checkpoints.mjs` accepts `roles` (`url`, `ready`, `signIn`), a `role` on every step, and `capture` steps, and checks that every step names a known role and that a role's `{name}` is captured before its first step. `runRoles()` in `src/audit.mjs` and `roleWindows()` in `src/roles.mjs` open each role's window on its first step (signing it in first), bring the step's window to the front with `page.bringToFront()` and point the virtual reader at it, keep each role's last focus target apart, and record `role` on every step and check. `readCapture()` reads `href` or `src` as a full address, `value`, `text`, or another attribute.
- Signed-in runs and journeys with roles keep restricted evidence: no screenshots, focus map, baseline, or video.
- **Tested** by `test/roles.test.mjs` (addresses, captured values, schema rules) and `test/verify-roles.mjs` on `fixtures/hackerrank-practice` (a two-step sign-in page, an interviewer dashboard with a candidate link, and a candidate page with name and email): session saved without the password and reused, a missing secret named, the two-role journey run browser only, with the virtual reader, and with VoiceOver and NVDA in `verify:native`, no fake credential in any report or session file, and a `discover --sign-in` scan from a path.

**What it uses.** Playwright browser contexts and `storageState`, Node's environment.

**Limitations**

- The defaults (`/work/login`, `#input-email`, `#input-password`, `button[type=submit]`) come from the description of the real pages and have only been run against the practice pages; check them on the first real run.
- No two-step codes, single sign-on, or CAPTCHA: use `npm run auth` for those.
- The session check opens the sign-in page; a site that shows the form even to a signed-in user makes the auditor sign in on every run unless `HR_INTERVIEWER_READY` is set.
- Journey steps press keys and never type, so typing beyond the sign-in has to happen before the journey.
- Bringing a window to the front relies on the browser; on a busy desktop the operating system can keep another window in front, which the speech probe would show as missing speech.

**Possible improvements**

- A `type` step that types non-secret text from the case file or the environment.
- A saved candidate session reused across runs, like the interviewer's.

## 6. Listening at Tab stops and after presses, and the reader's setup

**What it does.** After a read-through, the same screen reader presses Tab through the page and listens at every stop, then presses controls and listens to what follows. What it said is compared with what the browser exposes for the element, so a finding says what the reader said and what it should have said. Every report also records the operating system, the screen reader version, and the settings that change speech. LambdaTest and BrowserStack run similar checks on each step of their mobile app screen reader reports (duplicate role and state, visible label missing from the speech, meaningful speech); this does it on the web with VoiceOver and NVDA.

**How it is implemented**

- **Tab stops.** `tabWalk()` in `src/heard-tab.mjs` puts a marker button at the top of a freshly opened page, presses Tab through the reader up to `--tab-stops` times (60), and at each stop listens until the reader has spoken and stayed quiet for 900 ms (4 seconds at most). `focusedFacts()` reads the focused element's name, role, states (`aria-expanded`, `aria-pressed`, `aria-checked` or `checked`, `aria-selected`, required, invalid, `aria-disabled`), and its visible text or label text, with axe-core. A silent stop is pressed again from the element before it, as the journey steps do. The pass ends when focus comes back round or leaves the page.
- **Checks on the speech.** `heardFindings()` in `src/heard-checks.mjs`: `sr-label-not-heard` (the visible label is not in the speech), `sr-name-not-heard` (the exposed name is not in the speech), `sr-state-not-heard` (an exposed state is not said), `sr-role-in-name` (the name holds the role word, so it is said twice, as in "Submit button, button"), `sr-said-twice` (a role or state said twice in one announcement), `sr-developer-text` (a file name, class name, or code in the speech), and `sr-tab-silent`. Words are compared whole, with NVDA's spellings ("W 3C", "dot jpg") and the same role and state words as the ARIA-AT measure (`src/speech-words.mjs`). Only states that both readers say when focus lands are expected: an unselected tab and a toggle that is not pressed are not, because VoiceOver says nothing for them.
- **Presses.** `pressAndListen()` in `src/heard-press.mjs` opens the page again for each control, brings it to the front, focuses the control, lets the reader finish, then presses Enter (Space for a check box, switch, or radio button) through the reader and listens for up to 5 seconds. Two kinds of control are pressed:
  - the scan's findings that a press can confirm (`sr-message-silent`, `sr-change-silent`, `sr-opened-silently`, `sr-state-not-updated`), up to 10 a page, which `src/interact.mjs` now records with the control it pressed (`pressedTarget`) and the message it showed. `confirmFinding()` says "announced" when the reader said the message's first words or a state word, and "silent" when it said something else and the message was on the page. In `auto`, `applyPressVerdicts()` drops an announced finding and turns a silent one into a failure with what the reader said.
  - toggles found by `stateControls()` (`aria-expanded`, `aria-pressed`, switches, check boxes, unselected tabs, `summary`), up to `--press-toggles` (12 in `auto`), skipping names that sound like a lasting change. `pressFinding()` raises `sr-change-not-heard` when the exposed state changed but the reader did not say the new one.
  While controls are pressed, navigation and every request other than GET, HEAD, and OPTIONS are blocked, as in the page scan. With VoiceOver, the pass stops if another app comes to the front, so no speech from another app is kept.
- **NVDA reading order.** `placeByText()` in `src/reading-order.mjs` finds the element each NVDA item came from by its words, after removing the words NVDA adds (roles, states, list sizes, landmarks). Only text that one visible element alone holds is placed; the rest stays unplaced, because a wrong place would report a jump that is not there. The placed items go through the same `findJumps()` as VoiceOver's.
- **Setup.** `readerSetup()` in `src/screen-readers.mjs` records the macOS version (`sw_vers`) and VoiceOver's version (from `VoiceOver.app`), or the Windows version and the NVDA version Guidepup installed, and the speech settings: VoiceOver's preferences whose names mention verbosity, hints, punctuation, and the like, or NVDA's `speech`, `presentation`, `documentFormatting`, `virtualBuffers`, `keyboard`, and `mouse` settings. Keys that change by themselves (dates, counters, window places) are left out, and the rest gets a fingerprint. It is saved as `readerSetup` in audit, read-through, and ARIA-AT results, shown in the report header, and `compare` says when two runs ran on a different version or settings (`setupChange()`).
- **Where it runs.** `readThrough()` does the read-through, then the Tab pass, then the presses. `auto` turns all three on for each page it reads; `npm run reading-order` runs the Tab pass by default (`--tab-stops 60`) and presses toggles only with `--press-toggles`.

**Measured.** In the accuracy workflow, the checks run on every ARIA-AT scenario with the facts the person confirmed (their name, role, and state assertions) and on what the reader said there. ARIA-AT's examples are built to be correct, so every finding is a false alarm. See [accuracy and limits](../guides/12-accuracy-and-limits.md) for the numbers. `test/verify-heard.mjs --native` runs VoiceOver and NVDA on `fixtures/heard.html`, where each planted fault must be found and the fixed page must stay silent.

**What it uses.** The readers and browsers of section 1, axe-core for names and roles, `plist` to read VoiceOver's preferences.

**Limitations**

- Only Tab and Enter or Space are measured against people: ARIA-AT's human results cover Tab and Shift+Tab, so the press checks are tested on the planted faults only.
- The Tab pass and presses add about a minute a page or more, so `auto` does them only on the pages the reader reads (`--read-pages`).
- A press that loads new content with POST shows an error or nothing, because those requests are blocked.
- The setup's VoiceOver settings are chosen by their names, because Apple does not document the preference keys, and they are left out where the preferences file cannot be read: on GitHub's macOS 15 runners only the macOS and VoiceOver versions are recorded.

**Possible improvements**

- Measure arrow keys, Space, and Enter against ARIA-AT's human results for those commands.
- Press the controls inside menus and dialogs that a press opened, as the scan does.

