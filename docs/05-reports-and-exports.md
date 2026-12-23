# 5. Read and export reports

A single audit writes HTML, JSON, a violation workbook, and masked PNG screenshots for failed steps when permitted. A suite also writes `index.html`, `suite.json`, and `violations.xlsx` for all its runs. Open the HTML in a browser. It includes the run context, keyboard actions, before and after focus, check results, relevant announcement text, status changes, and failure screenshots. When the browser can no longer provide a screenshot, the step shows the capture error.

Each step also shows its element, cropped from the same moment. The border is part of the PNG. **Green** is a verified pass and **red** is a failure. **Amber** is blocked, inconclusive, needs review, or a best practice. **Blue** is a Tab stop recorded without a verdict. In browser-only mode, steps that need speech are amber because nothing was heard. Typed text is hidden, and editable or private regions are covered in gray. A step without a visible element has no element image.

Findings are grouped by Deque checkpoint, with the most serious first. Each rule shows its fix and its screen reader check once, followed by every affected element. The report has a light theme. **Charts**, folded under the summary so the report opens on the results, chart the findings by result, severity, kind of problem, the check that found them and, with several runs, by run; pressing a bar shows only those results, and pressing it again shows all. The sidebar has a search box, dropdowns for result, severity, run and the check that found it, **Clear filters**, and **Issue types**: every rule found, grouped by kind of problem. Click any screenshot or focus order map to open it full size; Escape closes it. Results, severities, kinds of problem and buttons carry icons, always beside their words.

Use **Download HTML** for a standalone copy with embedded screenshots and Excel export, **Download JSON** for structured evidence, **Download Excel and screenshots** to keep the workbook and its linked images together, **Download Excel** for the workbook alone, or **Print / Save as PDF**. The workbook with its screenshots is a ZIP file saved next to the report (`<report>-excel-and-screenshots.zip`), not inside it, so the report stays about half the size; keep the two files together, or share the ZIP on its own. A standalone copy from **Download HTML** has every screenshot and the workbook, but not that ZIP.

Merge JSON reports with the CLI. Each file can hold one run or a list of runs, such as the report's **Download JSON**.

```sh
npm run report -- --format html --output results/combined.html results/voiceover.json results/nvda.json
npm run report -- --format xlsx --output results/violations.xlsx results/voiceover.json results/nvda.json
```

## Guided checks

Some findings cannot be decided by a script, such as whether captions match the speech, whether alt text fits the image, whether a link makes sense in its sentence, or whether a page title names the page. In the HTML report, each such finding has a **guided check** next to it: one yes or no question, answered with icon buttons: a **tick** for the answer that means no problem, a **cross** for the one that means a problem, and a **question mark** for **Not sure**. Which of Yes and No is the tick depends on the question, so each button also shows a word (for example "Problem (Yes)") and screen readers hear the answer and what it means (for example "Yes, a problem to fix"). There is also an optional note and a hint where one helps.

- A question is asked for findings that are **Needs review** or **Inconclusive**, and for **Best practice** findings whose rule has a question of its own. Failures are already decided, so they get none. Rules without a question of their own get "Is this a real problem for screen reader or keyboard users?".
- The questions are in `src/guided.ts`. Each one says which answer means a problem: for "Does the text alternative describe what the image shows or does, in this place?" a **No** is a problem; for "Does the image show words that could be real text (not a logo)?" a **Yes** is.
- The side panel counts the answers, for example "3 of 12 answered, 1 found a problem".
- An answer is saved three ways: on the finding in the report's JSON (as `guided`, with the question, the answer, the note, and the time), so **Download JSON** and **Download HTML** carry it; in the browser's storage, so it is still there when you reopen the same report in the same browser; and, once the JSON is rebuilt into a report, in the Excel **Comments** column.
- To keep answers, use **Download JSON**, then rebuild the report from that file (here saved into `results/`). The new report shows every answer already given:

```sh
npm run report -- --format html --output results/answered.html results/accessibility-evidence.json
```

An answer is a person's judgment. It is saved beside the scripted result and never changes it, so a "problem" answer does not turn a finding into a failure.

## Compare two runs

`npm run compare` shows what changed between an earlier run (the baseline) and a later one: findings that are **new**, **fixed**, and **still open**.

```sh
npm run compare -- --baseline results/last-week --current results/today --output results/compare
npm run compare -- --baseline results/suite-main/suite.json --current results/suite/suite.json --fail-on-new
```

- `--baseline` and `--current` each take an evidence JSON (one run or a list of runs, such as `discover`, `audit` or `report --format json` write), a `suite.json`, or a folder, such as the folder `auto` writes.
- It writes `compare.json` and `compare.html` into `--output` (default `results/compare`). The HTML is the later run's report, with a **Compared with the baseline** section on top (a table for each page or journey, and the lists of new, fixed, and still-open findings), and a **New** badge on every new finding.
- The exit code is 0, or 1 with `--fail-on-new` when at least one new finding is a failure; 2 when it could not run. That makes it usable as a CI gate that fails only on new failures.
- A finding counts as the same when its rule, its checkpoint, and its element match (for a journey check, its step, key, and expected value instead of the element). Numbers of three or more digits in selectors are ignored, because generated ids change on every load. When restricted evidence hides the selectors, findings with the same rule are matched by count.
- Each page or journey is compared only with itself: the same case name, role, and reader. One that was blocked or had a runner error in either run is listed as not compared, so a page that failed to load never looks fixed. One found in only one run is listed as such.
- The results it compares are **Failed**, **Needs review**, **Best practice**, and **Inconclusive**. A finding whose result changed, for example from Needs review to Failed, is still open, and the report shows what it was.

To compare inside an existing report instead, give `report` a baseline:

```sh
npm run report -- --format html --output results/combined.html --baseline results/last-week/voiceover.json results/voiceover.json
```

## Excel violation fields

The workbook uses this column order.

Rule ID, Description, Help, Help URL, Impact, Manual SR, Needs Review SR, IGT, Selector, Summary, Source Code, Tags, Found By, Test Title, Test URL, Share URL, Created At, Screenshot URL, Fixed At, Fixed By, Issue Type, Comments.

- The workbook exports failures, best-practice advisories, and findings that need review. Use HTML for inconclusive, blocked, untested, or passing checks.
- **Help URL** links to the applicable Deque University guidance. **Impact** is the project's triage default or a case override and can be edited in Excel. Deque's severity for an axe-core rule does not imply the same severity for every checkpoint finding.
- **Manual SR** starts at **No**. **Needs Review SR** is **Yes** for findings that need review and **No** for the others. **IGT**, **Fixed At**, and **Fixed By** are blank for later triage. **Comments** holds the finding's Deque checkpoint with its fix and verify steps and, when a guided check was answered, the question, the answer and its date, and the note. **Created At** uses UTC.
- **Source Code** is the observed HTML element shell when the selector matches uniquely, with a limited set of structural attributes. **Found By** identifies the actual measurement method.
- **Share URL** and an optional hosted screenshot directory URL come from `--share-url` and `--artifact-base-url` or the suite settings `shareUrl` and `artifactBaseUrl`. Without a hosted screenshot directory, keep the workbook beside the report output so its relative PNG links work. The standalone HTML embeds its screenshots.

Reports from the demo faults are synthetic examples. Store staging screenshots and exports with the same access controls as the test environment.

Screenshots use run-specific folders so a new report cannot refer to an image from a previous run. For authenticated runs, restricted evidence is automatic. Use `--private-evidence` for other sensitive pages. Restricted evidence omits screenshots and raw page text. Public evidence masks common sensitive controls in screenshots and redacts recognizable email addresses and secrets from serialized text. Review evidence before sharing, including screenshots of pages with sensitive text outside marked controls.
