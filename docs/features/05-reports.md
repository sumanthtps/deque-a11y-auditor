# Reports

What each run writes, and how the report parts are built: the HTML report and its Excel and JSON companions, suggested fixes, reasons and waivers, findings tied to shared page parts, the trend chart, the coverage map, and the run video.

Back to the [feature index](README.md).

## 1. Redesigned accessible HTML report, plus Excel and JSON

**What it does.** Every run writes three files side by side in `results/`: a single-file HTML report, an Excel workbook in Deque's column layout, and the JSON evidence. The HTML report is itself accessible and can also download everything else.

**How it is implemented**

- **HTML.** `writeHtmlReport()` in `src/reporting.ts` builds one self-contained file: a skip link, a header with Download HTML, JSON, Excel, "Excel and screenshots" (ZIP), and Print buttons, a sidebar with a search box, dropdowns for result, severity, run (or page) and the check that found it, a live count (`role="status"`), **Clear filters**, a dashboard of bar charts whose bars are buttons that set the same filters, the issue types grouped by kind of problem (buttons with `aria-pressed`), the guided check tally and the contents, then each run with its summary, steps, screenshots, focus order maps, findings grouped by checkpoint, and the coverage map. Every screenshot and focus order map is a button that opens it full size in a `<dialog>`. The light theme, the sidebar, the dialog and the grouping of rules into kinds of problem are shared with the issue list that `npm run auto` writes first (`src/issue-report.ts`), in `src/report-ui.ts`. The evidence JSON is embedded in a `<script type="application/json">` and the script that drives filters and copy buttons is inline. A strict Content-Security-Policy allows nothing from the network: only inline styles and scripts, `data:` images, and the local video file. Each step's screenshot is framed green for a pass and red for a failure (`src/capture.ts`, `src/png.ts`).
- **Excel.** `writeViolations()` in `src/violations.ts` uses `xlsx-populate` to write one row per finding with Deque's 22 columns (Rule ID, Description, Help, Impact, Selector, Summary, Source Code, Tags, Found By, Screenshot URL, Issue Type, and so on), set column widths, and UTC timestamps.
- **ZIP.** `evidenceBundle()` in `src/bundle.ts` uses `jszip` to put the workbook and every step screenshot in one file, with the workbook's screenshot links pointing inside the ZIP.
- **JSON.** The run record itself (`writeJson()` in `src/files.ts`), which every other report can be rebuilt from with `npm run report`.
- **Redaction.** `--redact-screenshots` pixelates screenshots inside the HTML and ZIP (and blurs the video), and any report built later from that evidence stays pixelated. `--private-evidence` (restricted mode) keeps no screenshots, maps, or video.
- **Shards.** `src/merge-reports.ts` joins CI shards into one report per reader.
- **The report is tested for accessibility.** `test/verify-report-a11y.ts` opens the reports made by the verification steps (and the two slide decks), runs axe-core on them, and runs the auditor's own keyboard pass; any violation fails CI.

**What it uses.** Plain HTML, CSS, and JavaScript with no framework, `xlsx-populate` 1.21, `jszip` 3.10.

**Limitations**

- The Excel file and the ZIP are embedded in the HTML as base64 `data:` links, so a report with many screenshots becomes a large file that is slow to open.
- The PNG files saved next to the report are not pixelated by `--redact-screenshots`; only the HTML and its download are. Share the HTML file on its own.
- Screenshots of failing steps can show personal data from the page unless the run uses redaction or private evidence.
- There is no hosted view; reports are downloaded from CI artifacts and opened locally.

**Possible improvements**

- Write the ZIP and workbook as separate files and link them, with the embedded copies as an option, to keep the HTML small.
- Publish the merged CI report to GitHub Pages (already offered as an option, waiting for a decision).
- Add a SARIF export so findings can show in GitHub code scanning.

## 2. Suggested fix for each finding, with reasons and waivers

**What it does.** Most findings carry a suggested fix: the element's code as it is now and the same code changed, with a Copy button. Where the fix can be tried, the auditor applies it and runs the rule again. Every finding also says why it got its result, and a team can waive a known finding until a date.

**How it is implemented**

- **Fixes.** `suggestFix()` in `src/fixes.ts` reads the element's opening tag from the finding's source code (`startTag()`) and returns a fixed template per rule, filled in with what the auditor saw: a `<label for>` for an unnamed field, `aria-label` for an unnamed button or link, `alt` for an image, the visible label moved to the start of the name for label-in-name, a live region for silent messages, `aria-expanded` for silent disclosures, and so on. The same finding always gets the same fix. `addSuggestedFixes()` attaches them.
- **Checked fixes.** `verifyFixes()` takes up to 25 axe findings on rules in `checkableRules` (label, select-name, button-name, link-name, image-alt, input-image-alt, label-content-name-mismatch, tabindex), swaps the element for the fixed HTML in the live page, runs only that axe rule on it, and puts the element back. The report then says "Checked: the rule passes with this change" or "Checked: the rule still fails".
- **Self-test.** Where a practice page names the expected fix, the self-test also checks that the right fix was suggested ("Right fix suggested for N of M").
- **Reasons.** `explain()` and `addReasons()` in `src/verdicts.ts` give every check one sentence on why it got its result, for example "Focus reached X and stayed there" or "expected X, but it was not observed".
- **Waivers.** `loadWaivers()` reads `a11y-waivers.json` (or `--waivers`), each with a rule, an optional selector and page pattern (with `*`), a reason, an owner, and an end date. The date must be a real `YYYY-MM-DD` or the run stops with an error. `applyWaivers()` marks matching failures and advisories as Waived, with the reason, owner, and date; after the date they count again, and the report lists the expired waiver.

**What it uses.** axe-core for checking fixes; no AI.

**Limitations**

- Templates use placeholder words ("What this field is for", "What the image shows") that a developer must replace; a fix that is pasted as is passes the rule but is not a real fix.
- Only eight axe rules can be checked by swapping the element; fixes for screen reader, keyboard, and sequence rules are not verified.
- A fix is per element; a fix in a shared component template is up to the developer to find.
- Waivers match by rule, selector, and page; a selector that changes in a redesign makes the waiver stop matching.

**Possible improvements**

- Fill placeholders from nearby text where it is clear (a label's neighbouring text, an image's file name only as a hint), marked as a guess.
- Verify keyboard and live-region fixes by injecting them and re-running the relevant pass on that element.
- Allow waivers by component as well as by selector.

## 3. Findings grouped by component

**What it does.** A finding inside a shared part of the page, such as the site header, the footer, a named navigation, a sidebar, a dialog, or a named form, says which part it is. When `auto` crawls a site, the same finding on several pages is reported once, with the list of pages that share it, so it is fixed once.

**How it is implemented**

- `componentOf()` in `src/discover.ts` walks up from the finding's element to the nearest dialog, top-level `header` or `banner`, top-level `footer` or `contentinfo`, `nav`, `aside`, or a named form or search, and records a label such as `the navigation "Main"`.
- In `src/auto.ts`, findings are keyed by rule, place, a stable selector, the source code, and the result. A repeat on another page is folded into the first finding's `pages` list and its duplicate step is removed. Several controls that open the same kind of dialog are folded the same way into `states`.
- The report shows "Part of the site header, shared by N pages: fix it once".

- `auto` writes `index.html`, which lists each issue once (`issueList()` in `src/issues.ts`, drawn by `src/issue-report.ts`). Findings on one element for one checkpoint, from any check or from the VoiceOver or NVDA run of that page, are one place, led by the strongest finding (a failure first, then axe-core); the others stay as "also found". One element with the same markup on several pages is one place. Places that break one rule are one issue, and places with the same markup apart from ids, numbers, and text are counted together. The full evidence is in `details.html` beside it.

**Note on the wording in the feature list.** The evidence report groups findings by checkpoint and labels each with its component; `auto`'s issue list is the view with each problem once.

**Limitations**

- Components are found by landmarks and dialogs only. A shared card or widget that is not a landmark is not recognised.
- The folding key uses the selector and source code, so a component whose markup differs slightly between pages (for example an active menu item) is not folded.

**Possible improvements**

- Add a "by component" view in the report next to the "by checkpoint" view.
- Recognise shared widgets by matching normalised markup across pages, not only landmarks.

## 4. Trend chart for each page

**What it does.** Shows, per journey, whether things are getting better or worse across runs: the checkpoint pass rate and the number of findings.

**How it is implemented** (`src/history.ts`)

- `scoreOf()` records, per run, the time, case, role, reader, result, pass rate over the judged checkpoints, the number of failures and Needs review findings, and the count per checkpoint.
- `appendHistory()` adds the runs to a history file (`--history results/history.json`), keeping the last 200 entries. In CI, the `merge` job keeps one history file per reader in the Actions cache per branch, falling back to `main`.
- `trendChart()` draws an inline SVG of the last 30 runs of the same case, role, and reader: a solid line for pass rate and a dashed one for findings. The SVG has `role="img"` and an `aria-label` that says the change in words, there is a caption, and the numbers are in a table inside a `<details>`.

**What it uses.** Plain SVG, no chart library.

**Limitations**

- It needs at least two runs of the same journey, case, role, and reader before anything is drawn.
- The Actions cache expires after a week without use, so a quiet branch loses its history.
- It is per journey, not per page of a crawled site.

**Possible improvements**

- Store history as a committed file or a release asset, so it never expires.
- Add per-page history for `auto` runs, and mark the runs where a waiver started or ended.

## 5. Coverage map for every Deque checkpoint

**What it does.** Lists all 55 WCAG 2.2 level A and AA success criteria and says for each whether the auditor decides it fully, partly, or not at all, which rules check it, and which AI check helps. It is in `docs/coverage.md` and at the end of every HTML report.

**How it is implemented** (`src/coverage-map.ts`)

- `criteria` holds each criterion's level, coverage (`full`, `partial`, `judgment`), and a sentence on how it is checked.
- The rules per criterion are read from the rule tables (axe tags, `speech-rules.ts`, the sequence and keyboard rules), so the map cannot drift from the code.
- AI checks (`aiChecks`) show their measured agreement from `ai-agreement.json`, and a check counts as automated only at the bar in `judgment-thresholds.json`.
- `node src/coverage-map.ts --output docs/coverage.md` writes the Markdown, and `test/coverage.test.ts` fails if the committed file is out of date.

**Measured.** 6 criteria fully automated, 31 partly automated, 18 need judgment.

**Note on the wording in the feature list.** The map is organised by WCAG 2.2 success criteria, not by Deque checkpoint numbers. The Deque checkpoints each finding belongs to are shown on the findings themselves.

**Limitations**

- "Fully automated" means a scripted check decides the common failures and planted bugs or W3C cases prove it, not that every possible failure is caught.
- The coverage level is written by hand per criterion; only the rule lists are generated.
- A criterion with no finding is not a pass unless it is fully automated, which readers can misread.

**Possible improvements**

- Add a column with the Deque checkpoint numbers next to each criterion.
- Mark per report which criteria were actually exercised on that page (for example, no form means 3.3.x was not tested).

## 6. Run video with captions of what the reader said, fully configurable

**What it does.** Records a video of the page while each audit runs, with captions of what the screen reader said and a chapter per step, embedded in the report with "Watch at 0:12" buttons on each finding and step. It is on by default. In `auto` every window of the run is recorded: the page scan, the window that presses controls (and the keyboard explorer's, with `--explore`), and the screen reader's read-through, and the issue report plays them in order as **Video of the whole run**.

**How it is implemented** (`src/video.ts`)

- `videoSettings()` reads `A11Y_VIDEO` (`all`, the default, `failures`, or `off`) or `--video`, `A11Y_VIDEO_SIZE` (`small` 640x360, `medium` 960x540, `large` 1280x720, or `WIDTHxHEIGHT` up to 1920x1080), `A11Y_VIDEO_FPS` (1 to 30), `A11Y_VIDEO_QUALITY` (10 to 100), and `A11Y_VIDEO_OVERLAYS` (`on`, `off`, `auto`). In CI these come from repository variables or the manual run inputs, defaulting to all runs at medium size.
- `startVideo()` uses Playwright's `page.screencast.start()` to write a WebM file. Step titles can be drawn on the video as chapter overlays; `auto` turns them off with a real screen reader, so the reader never reads them out. With redaction, a full-page blur overlay with no text is shown.
- Each finding and step records the time it happened (`videoAt`). `finishVideo()` deletes the video if only failures are kept and the run passed; otherwise `videoTracks()` builds caption cues from what was heard per step and chapter cues per step (or per phase for a page scan: markup, Tab order, keyboard checks, skip link, zoom), and writes them as `.captions.vtt` and `.chapters.vtt` beside the video, with the same tracks embedded in the report.
- `startClip()` and `finishClip()` record the other windows: `probeInteractions()` (`src/interact.ts`) and `explore()` (`src/explorer.ts`) take a `watch` that starts a recording when their page opens and stops it before it closes, with a chapter for each part a press opened, and `readThrough()` (`src/reading-order.ts`) records the reader's window with a chapter for reading, the Tab stops and the presses. Each is listed on the run as `clips` (kind, label, file, length, chapters).
- `videoParts()` and `videoSection()` in `src/report-run.ts` put every video in run order, page by page, into one player in the issue report; it plays the next part when one ends, and lists the parts and their chapters. Captions go in as `data:` tracks, because a browser does not load a `.vtt` file beside a report opened from disk.
- With `--private-evidence` or a signed-in session without masked evidence, no video is recorded and the report says so.

**What it uses.** Playwright's screencast API, WebVTT.

**Limitations**

- Videos are the largest files a run makes: at medium size, about 1 MB a minute. `A11Y_VIDEO=off` turns them off.
- The parts are separate files played one after another, not one joined video.
- The video does not hide typed text the way masked screenshots do.
- The whole run is recorded and then deleted for a passing run in `failures` mode, so recording time is spent either way.
- Captions show what the reader said per step, not word-by-word timing.
- The video shows the browser page only, not the screen reader's own caption panel or the rest of the desktop.

**Possible improvements**

- Trim the video to the parts around failures in `failures` mode.
- Add an audio track from the real reader on macOS, where it can be captured, so people can hear the run.

## 7. Compare two runs: new, fixed, and still open

**What it does.** Lines an earlier run (the baseline) up with a later one and sorts every finding into new, fixed, or still open, so a team can see what a change broke or fixed without reading two whole reports. It is available on the command line (`npm run compare`), inside a rebuilt report (`npm run report -- --baseline ...`), and through the MCP server (`compare_runs`).

**How it is implemented** (`src/compare.ts`)

- `loadEntries()` reads an evidence JSON (one run or a list), a `suite.json` (following each run's `evidence` path), or a folder of them, such as `auto`'s output folder, and keeps the file each run came from so the report still finds its screenshots.
- `journeyOf()` names a journey by its case, role, and reader. `compareRuns()` compares each journey only with itself; one that was `blocked` or a `runner-error` in either run is `not-comparable`, and one found in only one run is `only-baseline` or `only-current`.
- `findingKey()` is the rule id, the checkpoint, and the element (selector and state), with runs of three or more digits ignored because generated ids change. A journey check, which has no rule, uses its step, key, and expected value instead.
- `compareJourney()` groups findings by key and matches them by count: the first matches are still open (with the earlier result kept as `was` when it changed), extra ones in the later run are new, and extra ones in the baseline are fixed. Matching by count keeps restricted evidence, where every selector reads "Restricted evidence", from collapsing many findings into one.
- New findings get `change: "new"`, which the HTML report already shows as a **New** badge, on discovery findings and on journey checks. `renderComparison()` in `src/reporting.ts` adds a **Compared with the baseline** section on top: a table per journey and the lists of new, fixed, and still-open findings.
- `writeComparison()` writes `compare.json` and `compare.html`. With `--fail-on-new`, the exit code is 1 when a new finding is a failure.
- Each run records the screen reader's setup (`readerSetup`: the operating system, the VoiceOver or NVDA version, and a fingerprint of the settings that change speech). When the two runs of a journey differ, `setupChange()` in `src/screen-readers.ts` says how, as `setupChanged` on the journey, in the summary sentence, and in the report's table, because a different version or verbosity can change what is said without any change to the page.
- The MCP tool `compare_runs` (`src/mcp-server.ts`) reads only inside the results and project folders, writes into a new run folder, and returns the counts, a one-line summary, each journey's counts, and the new and fixed findings.

**What it uses.** Plain JavaScript (`Map.groupBy`); no new package.

**Limitations**

- A finding is the same only when its element matches. A page whose markup changed enough to change the selector shows the same problem as one fixed and one new.
- Pages and journeys are matched by name, so renaming a case, or comparing `discover` runs of two different pages (both are called "Landing page"), compares things that are not the same.
- Only Failed, Needs review, Best practice, and Inconclusive findings are compared; checkpoint results and passes are not.
- The comparison report has no Excel download; rebuild with `npm run report -- --baseline ...` for one.

**Possible improvements**

- Match findings that moved by their markup and position too, as `mergeRepeated()` does across pages.
- Keep the last main-branch run in CI and compare every pull request with it, failing only on new failures.
- Compare checkpoint results and the trend history as well.

## 8. Guided yes or no checks for what a script cannot decide

**What it does.** Turns the findings that need a person into short questions in the HTML report, such as "Do the captions cover all the speech in the video, and match what is said?", "Does the text alternative describe what the image shows or does, in this place?", "Can you tell where this link goes, or what this control does, from its name and the sentence around it?", and "Does the page title say which page or step this is, and differ from other pages?". The answers are saved with the evidence.

**How it is implemented**

- `src/guided.ts` holds the questions by rule id (`guidedQuestions`), each with the answer that means a problem (`problemIf`) and an optional hint. `guidedQuestion()` gives a question to findings that are Needs review or Inconclusive, and to Best practice findings whose rule has one; other review items get "Is this a real problem for screen reader or keyboard users?". Failures get none.
- `guidedBlock()` in `src/reporting.ts` renders a `fieldset` with a `legend`, three radio buttons (Yes, No, Not sure) drawn as tick, cross and question mark icons, with the tick on whichever answer means no problem and the answer and its meaning kept in each button's name, a labelled note field, and the saved answer, next to the finding's suggested fix. The side panel shows "N of M answered, K found a problem", and a polite live region confirms each save.
- The report's script writes each answer onto its finding in the embedded evidence JSON (`guided`: question, `problemIf`, answer, note, `answeredAt`), so **Download JSON** and **Download HTML** carry it, and into `localStorage` under the runs' ids, so it survives a reload; a newer answer wins. `npm run report` on the downloaded JSON shows every answer already given.
- `src/violations.ts` adds an answered check to the Excel **Comments** column. The MCP server's `list_findings` returns each finding's question and answer, and run summaries include `guidedChecks` (asked, answered, problems).
- The answer never changes the scripted result: it is a person's judgment, kept beside it.

**What it uses.** Plain HTML form controls and the report's existing inline script; no new package.

**Limitations**

- Questions are asked only where a finding exists. An image whose alt text raised no finding gets no question, so a full alt-text review still needs a person to go through the page.
- Answers in browser storage stay in that browser; they reach other people only through Download JSON or Download HTML.
- If the browser blocks storage for the page, the answer is kept only until the page is closed, unless it is downloaded.

**Possible improvements**

- Ask page-level questions for checkpoints that are "Test by hand", such as captions for every video and the page title of every page.
- Let a "problem" answer raise a failure in a rebuilt report, behind an option, for teams that want a person's verdict to count.
- Measure how often people's answers agree with the AI judgment checks for the same rules.

## Run screenshots, the reading order map, and the report's sections panel

**What it does.** `auto` takes a screenshot of each page as it loaded and of each part a press opened (up to 40 a page), and saves a full-page picture with each item the screen reader read framed and numbered in reading order. The issue report has a **Report sections** panel (Overview, Start here, Issues, Pages tested, What the screen reader said, Video of the whole run, Screenshots of the run, Notes and settings, and the files beside the report) that marks the part in view, and every statement the reader made is shown whole: on each issue card at its element, and page by page in **What the screen reader said**.

**How it is implemented**

- `takeRunShot()` in `src/run-media.ts` writes a JPEG (quality 70, pages cut at 9000 pixels tall) into `page-N-screenshots/run/` with the evidence masks, and lists it on the run as `screenshots`. `A11Y_SCREENSHOTS=off` turns these off; restricted evidence takes none. `scanState()` (`src/discover.ts`) takes the page shot before the markup scan and a shot after each part a press opened.
- `saveReadingMap()` in `src/reading-order.ts` takes a full-page picture after the read-through and `drawReadingMap()` in `src/focus-map.ts` frames and numbers each item that has a place (red for an item read after one below or after it), with no numbers covering each other. It is saved as `spoken-N-screenshots/reading-order-map.png` and listed as `readingMap` (how many items were placed, and whether by VoiceOver's boxes or NVDA's words). `run.heard` keeps every item's words whole, its number, and `placed: false` when it could not be put on the page; `tabHeard` and `pressHeard` keep every word too.
- `speechBySelector()` in `src/report-run.ts` matches a finding to what the reader said at the same selector (at its Tab stop or after a press), and the card shows that statement. `writeIssueReport()` (`src/issue-report.ts`) builds the panel and the sections; the pictures and videos are linked as files beside the report, so the report stays small.

- Taken from BrowserStack's reports (its screen reader scan report and its automated test report, read from its public docs on Dec 24): a player that steps through the transcript (`stepperScript` in `src/report-run.ts`, with `heard[].box` for the frame on the map and the browser's `speechSynthesis` for **Read aloud**), a transcript download, a checkpoint list like its WCAG conformance view (`writeIssueReport()`, from each run's `checkpoints`), a table view of the issues with a CSV download of the ones shown (`tableScript`), and how many findings are new and no longer found since the last run in the overview.

**Limitations**

- A run's pictures and videos are files beside the report, so the report shows them only while the folder is kept together.
- NVDA gives no positions: an item whose words match no single element on the page is listed as not placed.
- A finding is matched to a statement only when the scan and the reader name the element by the same selector.
