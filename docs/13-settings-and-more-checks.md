# Settings and more checks

These sections were in the README. They are here so the README can stay a short start guide. Nothing in them changed.

- [Settings](#settings)
- [Optional AI checks](#optional-ai-checks)
- [Focus order map, sequence checks, and the vision check](#focus-order-map-sequence-checks-and-the-vision-check)
- [Video of each run](#video-of-each-run)
- [Faster runs on CI](#faster-runs-on-ci)
- [How accuracy is guarded](#how-accuracy-is-guarded)
- [More checks](#more-checks)
- [Research checks](#research-checks)
- [Forms, sign-in, languages, and documents](#forms-sign-in-languages-and-documents)
- [What is covered, and AI checks for the rest](#what-is-covered-and-ai-checks-for-the-rest)
- [Multi-model review of pull requests](#multi-model-review-of-pull-requests)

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

Command options such as `--browser`, `--focus-ms`, `--speech-ms`, `--vision`, `--vision-batch`, and `--no-focus-map` are listed in [running audits](03-running-audits.md).

## Optional AI checks

AI checks give a second opinion on what a screen reader announced. They never change a result, and they can run for free:

```sh
npm run ai-review -- results/voiceover.json                                  # picks an installed AI CLI or a running Ollama
A11Y_AI_PROVIDER=cli:claude npm run ai-review -- results/voiceover.json     # Claude Code, already signed in
A11Y_AI_PROVIDER=ollama npm run ai-review -- results/voiceover.json         # Ollama on this computer
A11Y_AI_PROVIDER=gemini GEMINI_API_KEY=... npm run ai-review -- results/nvda.json  # Gemini free tier
```

`cli:gemini`, `cli:codex`, `cli:ollama`, and `groq` work too. In GitHub Actions, the accuracy workflow runs a free model in Ollama on the runner, with no setup. See [step 11](11-accuracy-and-ai.md).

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

[The coverage map](coverage.md) lists all 55 WCAG 2.2 level A and AA success criteria and says, for each one, whether the auditor decides it fully, partly, or not at all, and which rules check it. It is generated from the rule tables by `node src/coverage-map.ts`, a unit test fails if it is out of date, and every HTML report ends with the same map. A criterion with no finding is not a pass unless it is fully automated.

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
