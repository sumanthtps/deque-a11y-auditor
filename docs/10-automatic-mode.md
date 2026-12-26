# 10. Automatic mode

One command finds the pages of a site, tests each one, presses what can be pressed, lets the screen reader read the pages, and writes one report that lists each issue once. No test files are needed.

The easiest way in is `npm start`: it makes `.env` for you, asks for the site and the page to start from, asks before it names a site as a test site, checks the screen reader setup, says what will happen, runs this mode, and opens the report. The rest of this guide is for setting things up by hand and for every option.

## Set it up once

Copy `.env.example` to `.env` in the repository folder, and fill it in:

```sh
cp .env.example .env
```

```sh
BASE_URL=https://staging.example.com
A11Y_PAGE=/work/interviews
HR_INTERVIEWER_EMAIL=interviewer@example.com
HR_INTERVIEWER_PASSWORD="put#it in quotes if it has a # or spaces"
A11Y_TEST_SITE=staging.example.com
A11Y_EVIDENCE=masked
```

Every command reads `.env` by itself. A value set in your shell wins over the file. `.env` is in `.gitignore`: never commit it.

## Run it

```sh
npm run auto
```

Open `results/auto/index.html`. Use it only on a site that you are allowed to test.

At its start, auto prints the names (never the values) of the settings it read from `.env`, any that your shell also sets and so override the file, and any value that an unquoted `#` cut short. Then it says where it starts, whether it signs in, and where the report goes. `npx deque-a11y-auditor doctor` prints the same check about `.env`.

With the settings above, that one command:

- starts at `A11Y_PAGE`, a path from `BASE_URL` or a full `https://` address. Without it, `BASE_URL` itself is the start.
- signs in as the interviewer, because `HR_INTERVIEWER_EMAIL` and `HR_INTERVIEWER_PASSWORD` are set and the page is on the `BASE_URL` site. The session is saved in `.auth/interviewer.json` and reused while it works.
- presses controls on the signed-in pages, because `A11Y_TEST_SITE` names the site as a test site.
- lets VoiceOver read the pages on a Mac, or NVDA on Windows. Leave the computer alone during this part. On Linux there is no screen reader.
- keeps readable evidence, because `A11Y_EVIDENCE=masked`. Typed text, emails, and tokens are still hidden.

Every other choice is a line in `.env` too. An option on the command line, such as `npm run auto -- /other/page --max-pages 5`, wins over the file for that run.

| To change | In `.env` | Or on the command line |
| --- | --- | --- |
| The page to start from | `A11Y_PAGE=/work/interviews` | the page itself, or `--url` |
| Scan as a visitor, without signing in | `A11Y_ROLE=signed-out` | `--signed-out` |
| Sign in as the candidate | `A11Y_ROLE=candidate`, the interview link as `A11Y_PAGE`, and `HR_CANDIDATE_NAME` and `HR_CANDIDATE_EMAIL` | `--role candidate` |
| Skip the screen reader | `A11Y_SCREEN_READER=off` | `--no-screen-reader` |
| Read more pages with the screen reader (5 by default) | `A11Y_READ_PAGES=10`, or `all` | `--read-pages 10` |
| Listen at more or fewer Tab stops on each page the screen reader reads (60 by default) | | `--tab-stops 120`, or `--tab-stops 0` to skip the Tab pass |
| Press more or fewer toggles with the screen reader listening (12 by default) | | `--press-toggles 20`, or `--press-toggles 0` to skip them |
| Listen once to each repeated control, such as the same button on every row, instead of at every copy (off by default) | `A11Y_LISTEN_REPEATS=once` | `--listen-repeats once` |
| Test fewer or more pages (20 by default) | `A11Y_MAX_PAGES=5` | `--max-pages 5` |
| Stop one page's scan after this many minutes (10 by default), so a page that never settles still leaves a report. Pressing controls stops at 60% of this time, so on a page where every press reloads slowly the checks after the presses still finish; the controls left are listed as untested | `A11Y_PAGE_MINUTES=5` | |
| Press nothing | `A11Y_PRESS_CONTROLS=off` | `--look-only` |
| Write the report somewhere else | `A11Y_OUTPUT=results/interviewer` | `--output results/interviewer` |
| Wait for an element that only signed-in users see | `A11Y_LANDING_READY="#dashboard"` | `--landing-ready '#dashboard'` |

Without a ready selector, a signed-in page counts as signed in unless loading it sent the scan on to a page with a password field. The interviewer is signed in by itself only for a page on the `BASE_URL` site.

## What it does

1. Follows links on the same site, up to `--max-pages` (20). Pages near the start page come first (under it, then beside it in its folder, then in folders below that), and links in the page's content come before links in the header, navigation, and footer, so the logo, home, and sign-in links that every page has do not use up the limit. It tests up to `--per-section` (3) pages of a section such as `/items/*`, because they usually share a layout. If the start page moves to another site, as `www.washington.edu/accesscomputing/AU` moves to `projects.accesscomputing.uw.edu`, the scan says so and tests that site, unless `--landing-ready` is set (a signed-in scan), where a move to another site stops the run. A page load that runs out of time after 20 seconds is tried once more with 45 seconds to wait.
2. Accepts cookie notices and simulates the camera and microphone.
3. Scans each page and presses Tab through it.
4. Presses every control it can find: buttons, links that open something on the page, tabs, switches, comboboxes, disclosure buttons, and the clickable `div` and `span` elements that web apps use, which have a click handler or a pointer cursor and no role. Then it presses the controls inside each menu, dialog, or panel that opened, such as Copy link in a row's menu. It scans what each press revealed, and checks dialogs (role, focus, Escape, focus return), toggles (does the state change, not only the look), content that opens in place (`aria-expanded`), and messages (is it announced, does it stay long enough). The report names the control that was pressed.
5. Presses controls that look alike once: the same button on each of 12 rows is pressed on the first row only. Icon buttons with no words are told apart by their title, label, test id, and icon, and one whose classes, id, or icon sound unsafe (a trash can, a sign-out arrow) is never pressed. Up to 60 controls are pressed on each page, and up to 8 inside each thing they opened.
6. Lets VoiceOver or NVDA read the first pages found, the start page first. On each of those pages the screen reader then does three more things, one at a time, on a freshly opened page:
   - **Listens at each Tab stop**, up to `--tab-stops` (60). At a Tab stop a reader speaks in focus mode, where states and group names are said. Each stop's speech is compared with the name, role, and states the browser exposes: a visible label or name it did not say, a state it did not say, a role or state said twice (`Submit button, button`), or a file name or code in the speech (`IMG_2041.jpg`). With `A11Y_LISTEN_REPEATS=once`, a stop that copies a control already heard (same tag, role, classes and states, and the same name once numbers are taken out) is pressed past without listening, which saves about 6 seconds a stop on a long table. The copies are assumed to sound like the first, so a difference in one row would be missed; the report's review notes and coverage line say how many stops were skipped. It is off by default.
   - **Presses the controls the scan found silent** (up to 10) and listens. If the reader announced the message, the new state, or that something opened, the scan's finding is dropped. If it said nothing about it, the finding becomes Must fix, with what the reader said.
   - A control that the read-through passed but the reader announced at a Tab stop counts as announced. When the read-through stops early, at the item limit or because the reader could not move past an element while much text was still below (VoiceOver in nested layout tables), only the part before the item it stopped at is checked for content it skipped, and the coverage line says why it stopped.
   - **Presses toggles** (disclosure buttons, toggle buttons, switches, check boxes, and tabs), up to `--press-toggles` (12), and checks that the reader said the new state, such as expanded or pressed. Each control is pressed once and the page is opened again before the next one. This step is skipped with `--look-only`.
   The report's notes say how many scan findings were dropped or confirmed, and which screen reader version and settings ran.
7. Compares the pages with each other. It flags a link to one address, or a control with one id, that is named differently on two pages, and one title used by pages whose main headings differ. Both are for a person to confirm.

Frames from other sites, such as adverts and embedded video players, are that site's code: what is inside them is not tested, and the notes say how many there were. Adverts on the page itself (their wrappers, labels, and loading messages) are left out of the issues too. Each frame element on the page is still checked for a title (2.4.1.b).

Pages that open only through buttons are not found. Give their address in a separate run.

## The report

`results/auto/index.html` lists each issue once, worst first, in a light theme. A **Report sections** panel on the left lists every part of the report with its count and marks the part you are reading; under it are the filters and the issue types. The parts, in order:

- **Overview**: **Must fix**, **Check by hand**, **Best practice** and **pages tested** counts, a line on how findings became issues, a box each for the screen reader, the video, the screenshots, the full evidence and, after an earlier run, how many findings are new and how many are no longer found, and **Charts**, folded: bar charts of the issues by result, severity, kind of problem, the check that found them, and page (when issues are on more than one). Pressing a bar shows only those issues, and pressing it again shows all. The full evidence page leads with the same issue count.
- **Start here**: the issue to begin with, three lines on how to read the report, and every issue in one list that jumps to its card.
- **Issues**, as cards or, with **Table**, as one table with every issue on a row and the whole statement the screen reader said at it; **Download shown issues (CSV)** saves the issues the filters show. The cards are grouped under **Must fix**, **Check by hand** and **Best practice**, each with a line on what to do with them. Each card has its title first, then its result, severity, places, kind of problem and checkpoint; what is wrong; **what VoiceOver or NVDA said** at the element, every word of it, at its Tab stop or after it was pressed (when a reader ran); the **name and role given to screen readers**; a **Where** box (element, page, the control pressed to show it) and a **How it was found** box (the checks that found it, what other checks said, the AI verdicts). How to fix and the suggested code change are folded under it.
- **Checkpoints**: each Deque checkpoint with its worst result across the pages (failed or check by hand), the issues under it and the pages it was found on. The checkpoints where no check found a problem are folded under **N checkpoints that need a person**, because no problem found is not a pass.
- **Pages tested**: each page with a picture of it as it loaded, its issue counts, what the screen reader read on it, and a link to its full evidence, then the pages found but not tested with the reason.
- **What the screen reader said**, page by page: a full-page picture with each item the reader read framed and numbered in the order it read them (a red number was read after an item shown below or after it), then every item with all the reader said, every Tab stop with the component and the whole statement, and what it said after each press. **Previous**, **Play** and **Next** go through the items one at a time in the order the reader said them: the item's words show above the picture, its place is framed in orange on the picture, and its row is marked. **Read aloud with this browser's voice** speaks each item while it plays, and **Download what VoiceOver said (text)** saves every item as a text file. The number beside each row jumps to that item. VoiceOver gives the place of each item on the screen. NVDA gives none, so its items are put on the page by matching their words; an item that cannot be placed is marked **Not placed** in the list. Without a screen reader, this part lists what the browser gives a screen reader at each Tab stop.
- **Video of the whole run**: every video in the order it was made (each page's scan, the window that pressed its controls, and the screen reader's read-through) in one player that plays them one after another, with a list of parts and chapters to jump to.
- **Screenshots of the run**, page by page: each page as it loaded, what each press opened, and the reading order map.
- **Notes and settings**: what was pressed, what the screen reader did, and what was left untested.

Also:

- The filters: a search box and dropdowns for **Result**, **Severity**, **Page** and **Found by** (each shown when there is more than one value to choose), a live count of the issues shown, and **Clear filters**. **Issue types** lists every rule found, grouped by kind of problem (heard by the screen reader, names and labels, roles and states, keyboard and focus, announcements and messages, images and media, structure and reading order, pages, links and language, colour and layout). Choosing a kind or a rule shows only those issues; choosing it again shows all.
- Results, severities, kinds of problem, sections and buttons carry icons, always beside their words. Every picture opens full size in a dialog when clicked. Escape, **Close** or a click outside the picture closes it.
- Each element is named the way a tester finds it on the page: its role, its name, and its table row and column or the heading it sits under, such as `button with no name, row "Frontend pairing 1", column "Actions"`. The CSS selector is beneath it, small, for developers; when an element has many, the rest are folded under **All N selectors**.
- **All places** lists every element with the issue, with a picture of each of the first 24. Places with the same markup, such as the same button on 12 rows, are one line that names the rows, with **Each place** folded inside it.
- "Found by **Page scan**" means the speech rules read the page's code; no screen reader ran. What VoiceOver or NVDA said is found by the reader's own name.

Videos and screenshots are on by default and stay as files beside the report (`page-1-video.webm`, `page-1-presses-video.webm`, `spoken-1-reader-video.webm`, and the `page-1-screenshots/run/` and `spoken-1-screenshots/` folders), so the report itself stays small: keep the folder together when you share it. `A11Y_VIDEO=off` and `A11Y_SCREENSHOTS=off` in `.env` turn them off; the picture of each issue's element stays either way. Private evidence (`A11Y_EVIDENCE=private`, the default for a signed-in run without `A11Y_EVIDENCE`) records no video and takes no screenshots of the run, because pictures show the page's content. Masked evidence hides typed text and private fields in every screenshot. The same paths are in each page's JSON (`video`, `clips`, `screenshots`, `readingMap`, and `heard`, `tabHeard` and `pressHeard` with every word the reader said).

Findings are merged into issues in three ways. One element found by several checks for one checkpoint (axe-core, the page scan, the keyboard check, VoiceOver or NVDA, an AI check) is one place. The same element with the same markup on several pages, such as the site header, is one place on those pages. Places that break the same rule are one issue, and places whose markup is the same apart from ids, numbers, and text are counted together, because one fix in the shared component covers them.

`results/auto/details.html` has the full evidence: each page's findings, every step, the Tab path, what the screen reader said (the numbered reading order map and every statement), the videos and screenshots, and the checkpoint coverage. Each issue links to it. `violations.xlsx` has one row for each finding.

## What it never does

It does not follow links such as Log out or Delete, and it does not press controls whose names suggest a lasting change, such as Delete, Remove, Submit, Send, Save, Sign out, Pay, Start, or End. While it presses controls, it blocks navigation, every request other than GET, HEAD, and OPTIONS, and messages over web sockets. The screen reader's presses block navigation and the same requests too. Content that an app loads with POST is therefore missing after a click. Forms are submitted empty only with `--submit-empty-forms`.

## Approve the behavior once

Check the Tab order and, with a screen reader, the spoken order in the first report. If they are right, approve them:

```sh
npm run auto -- --approve
```

Later runs report every difference from the approved behavior. Findings stay in the report even if you approve, so a known problem is not hidden. Each run also marks findings that are new since the run before, and counts those no longer found. Pages with changing content, such as news, always differ.

## Signed-in pages

Use a test account on a test site. The auditor signs in by itself from `.env` (see [Use separate role sessions](04-roles-and-auth.md)), or you can give a session you saved with `npm run auth`:

```sh
npm run auto -- https://staging.example.com/home --role candidate --storage-state .auth/candidate.json
```

Use a separate `--output` folder for each role. Signed-in reports keep only fingerprints of page content unless `A11Y_EVIDENCE=masked` or `--masked-evidence`; `--private-evidence` keeps only fingerprints even when `.env` says masked.

## What still needs a person

Whether names, headings, and alternative text are right, whether the reading order keeps the meaning, actions that the tool never presses, and every checkpoint listed as Test by hand in the full evidence.
