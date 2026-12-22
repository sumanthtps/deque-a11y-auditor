# 10. Automatic mode

One command finds the pages of a site, tests each one, presses what can be pressed, lets the screen reader read the pages, and writes one report that lists each issue once. No test files are needed.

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
| Test fewer or more pages (20 by default) | `A11Y_MAX_PAGES=5` | `--max-pages 5` |
| Press nothing | `A11Y_PRESS_CONTROLS=off` | `--look-only` |
| Write the report somewhere else | `A11Y_OUTPUT=results/interviewer` | `--output results/interviewer` |
| Wait for an element that only signed-in users see | `A11Y_LANDING_READY="#dashboard"` | `--landing-ready '#dashboard'` |

Without a ready selector, a signed-in page counts as signed in unless loading it sent the scan on to a page with a password field. The interviewer is signed in by itself only for a page on the `BASE_URL` site.

## What it does

1. Follows links on the same site, in page order, up to `--max-pages` (20). It tests up to `--per-section` (3) pages of a section such as `/items/*`, because they usually share a layout.
2. Accepts cookie notices and simulates the camera and microphone.
3. Scans each page and presses Tab through it.
4. Presses every control it can find: buttons, links that open something on the page, tabs, switches, comboboxes, disclosure buttons, and the clickable `div` and `span` elements that web apps use, which have a click handler or a pointer cursor and no role. Then it presses the controls inside each menu, dialog, or panel that opened, such as Copy link in a row's menu. It scans what each press revealed, and checks dialogs (role, focus, Escape, focus return), toggles (does the state change, not only the look), content that opens in place (`aria-expanded`), and messages (is it announced, does it stay long enough). The report names the control that was pressed.
5. Presses controls that look alike once: the same button on each of 12 rows is pressed on the first row only. Icon buttons with no words are told apart by their title, label, test id, and icon, and one whose classes, id, or icon sound unsafe (a trash can, a sign-out arrow) is never pressed. Up to 60 controls are pressed on each page, and up to 8 inside each thing they opened.
6. Lets VoiceOver or NVDA read the first pages found, the start page first.
7. Compares the pages with each other. It flags a link to one address, or a control with one id, that is named differently on two pages, and one title used by pages whose main headings differ. Both are for a person to confirm.

Pages that open only through buttons are not found. Give their address in a separate run.

## The report

`results/auto/index.html` lists each issue once, worst first:

- **Must fix**, **Check by hand**, and **Best practice** counts at the top, with buttons to show one kind and a search box.
- Each issue shows its severity, its checkpoint, a picture of the element, what a screen reader gets for it (its role and name), how many places have it and on which pages, the control pressed to show it, what other checks said about the same element, an AI verdict when `--ai-judgment` was used, how to fix it, and a suggested code change.
- **All places** lists every element with the issue.
- **Pages** lists each page with its issue counts, and the pages found but not tested with the reason.

Findings are merged into issues in three ways. One element found by several checks for one checkpoint (axe-core, the screen reader scan, the keyboard check, VoiceOver or NVDA, an AI check) is one place. The same element with the same markup on several pages, such as the site header, is one place on those pages. Places that break the same rule are one issue, and places whose markup is the same apart from ids, numbers, and text are counted together, because one fix in the shared component covers them.

`results/auto/details.html` has the full evidence: each page's findings, every step, the Tab path, what the screen reader read in order, the video, and the checkpoint coverage. Each issue links to it. `violations.xlsx` has one row for each finding.

## What it never does

It does not follow links such as Log out or Delete, and it does not press controls whose names suggest a lasting change, such as Delete, Remove, Submit, Send, Save, Sign out, Pay, Start, or End. While it presses controls, it blocks navigation, every request other than GET, HEAD, and OPTIONS, and messages over web sockets. Content that an app loads with POST is therefore missing after a click. Forms are submitted empty only with `--submit-empty-forms`.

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
