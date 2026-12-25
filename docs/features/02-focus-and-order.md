# Focus and order

How the auditor checks where keyboard focus goes: the order it moves in, whether it can be seen, how dialogs hold and return it, what happens after an in-app page change, and the random keyboard explorer.

Back to the [feature index](README.md).

## 1. Sequence-aware order checks and an order baseline diff

### 1a. Sequence checks

**What it does.** Compares each step of a journey with the steps before it: does Tab move forward in the visual reading direction, does the spoken name contain the visible label, is focus on something visible and inside an open modal, and is a group, dialog, list, or table column announced when focus enters it.

**How it is implemented**

- After every step, `stepContext()` runs `readContext()` from `src/sequence.ts` in the page. It records the focused element's box, whether it is pinned (fixed or sticky), the visible label and accessible name, and the dialog, group (fieldset legend or ARIA group name), list (with item count), and table column it sits in.
- `sequenceFindings()` groups the steps into runs of unbroken Tab or Shift+Tab presses on one page. The step before a run counts as the starting point only if it was itself a Tab, Shift+Tab, or arrow step, because Enter on a skip link legitimately moves where the next Tab starts.
- Direction comes from `findJumps()` in `src/order.ts`. Structural announcements ("main", "navigation", "1 of 2"), pinned elements, and containers that hold the next item are dropped. A move is a jump when the next item sits fully above the previous one with overlapping columns, or beside it to the left on the same row (to the right on right-to-left pages). Moving to the top of the next column is allowed.
- The other kinds: `label-in-name` (visible label words not inside the accessible name, WCAG 2.5.3), `hidden-focus`, `left-dialog`, and four "entered without hearing" checks (`group-not-announced`, `dialog-not-announced`, `list-not-announced`, `column-not-announced`) that compare the context with the captured speech.
- `sequenceChecks()` turns them into `sequence-*` findings, always **Needs review**, and they never change a checkpoint verdict.

### 1b. Order baseline diff

**What it does.** Saves the order focus moved through a journey once and flags later runs where another element took focus at a step, an element moved far on the page, or steps stopped taking focus.

**How it is implemented.** `src/baseline.ts`: `focusSignature()` keeps, per focused step, the key, element, accessible name, and rounded top-left position. `baselineDrift()` compares step by step: a different element or name is an `element` drift, the same element more than 160 px away is a `moved` drift, and missing steps are reported once. `checkBaseline()` writes the file on the first usable run or with `--update-baseline`. Findings are `baseline-order-drift`, Needs review. In CI, baselines are restored from the Actions cache per branch, falling back to `main`, and the `merge` job collects every machine's files and saves one set, so a case finds its baseline whichever shard it lands on.

**What it uses.** Playwright, in-page DOM geometry (`getBoundingClientRect`, `getComputedStyle`), the GitHub Actions cache.

**Limitations**

- Direction is judged from boxes. Grids, carousels, masonry layouts, and multi-column articles can legitimately "jump" and need a person.
- The visible label is a heuristic (`<label>`, own text, or placeholder); custom label patterns can give false "label not in name" findings.
- The "entered without hearing" checks need captured speech, so they do nothing in browser-only runs.
- Baselines key on the step number, so inserting one step early in a journey shifts every later step and reports many drifts.
- The 160 px threshold is fixed; a responsive layout change can trip it.

**Possible improvements**

- Align baseline steps by element identity (a longest-common-subsequence match) instead of by step number.
- Learn per-page layout tolerances, or ignore moves when the whole page shifted by the same amount.
- Detect grid and carousel containers and judge order within them by row and column.

## 2. Numbered full-page focus map

**What it does.** Draws every focused element of a journey on a full-page screenshot, framed and numbered, with arrows from step to step. A move already flagged as out of order is drawn in red. The map is in the HTML report and the Excel and screenshots download, and the vision check gets crops of it.

**How it is implemented** (`src/focus-map.ts`)

- `focusMapRecorder()` takes a full-page shot at the start with `takeOverview()`, which scrolls through the page once so lazy content loads, scrolls back, and calls `page.screenshot({ fullPage: true })` with the evidence masks applied.
- A new page or a dialog opening or closing (a change of `segmentKey()`) starts a new segment with a fresh shot, so each map shows the page as it looked for those steps. Later shots do not scroll, because scrolling mid-journey could close an open menu.
- `save()` decodes the PNG with the small writer in `src/png.ts`, draws frames, arrows, and number badges with its own pixel routines (`strokeRect`, `line`, `arrow`, `badge` with a built-in 3x5 digit font), and writes `focus-map-N.png`. Steps flagged `sequence-direction` are drawn in the `jump` colour.
- `viewAround()` and `downscale()` cut views around a step and its neighbours for the vision check, at most 1024 px on a side so they stay sharp.
- `--no-focus-map` turns it off; restricted (private) evidence never gets a map.

**What it uses.** Playwright screenshots, and a dependency-free PNG decoder and encoder in `src/png.ts`.

**Limitations**

- Chromium draws fixed and sticky headers once, at their position for the top of the page, so steps inside a sticky header can appear in the wrong place on a long page.
- Very long pages make large images; there is no tiling.
- The digits are a tiny bitmap font, so badges overlap when many steps are close together.
- Content inside scrolling panels is drawn as the panel showed it, not fully expanded.

**Possible improvements**

- Render the map as an SVG overlay on the screenshot in the HTML report, so badges stay readable and can link to their steps.
- Offset overlapping badges, and tile very long pages.
- Draw pinned elements in a separate strip.

## 3. Hidden or off-screen focus

**What it does.** Flags a focus stop that is invisible while focused, outside the visible area, fully covered by fixed content (WCAG 2.4.11), or that shows no visible change when focused (including in Windows high contrast).

**How it is implemented**

- The keyboard pass, `keyboardPass()` in `src/keyboard.ts`, presses Tab up to 400 times. At each stop, the in-page helper records `hidden` (no size, transparent, or clipped by an `overflow: hidden` ancestor), `offscreen` (outside the viewport), and `covered` (fully under a fixed or sticky element: every sample point on the element lands on one fixed or sticky layer that does not hold the element itself, looked at once scrolling has settled, so a link in a sticky header is not covered by that header).
- A control that takes focus and whose own script removes it at once (`onfocus="blur()"`) is recorded as a stop and reported as `kb-focus-thrown` (2.4.7.a, failure), instead of the pass ending there as if the page had ended.
- It then reports `kb-focus-hidden` and `kb-focus-covered`, plus `kb-no-indicator` when nothing changes on screen on focus. Stops whose computed styles stay the same when focused get a pixel check: `changesOnFocus()` screenshots the element with a 10 px margin focused and unfocused (animations off) and compares the pixels. It also reports `kb-no-indicator-forced-colors` after switching to `forcedColors: "active"` with `page.emulateMedia`, because a focus style made only of a shadow or background colour disappears in high contrast mode.
- During journeys, the sequence check adds `sequence-hidden-focus` (section 1a). The keyboard explorer (section 6) checks again after every key, waiting 600 ms first because skip links often fade in.

**What it uses.** Playwright, in-page geometry and computed styles, Chromium's forced-colors emulation.

**Limitations**

- When the layer on top is a cookie or consent notice that the scan could not close (its id or class names a consent manager such as Sourcepoint, OneTrust or Didomi, or it holds such a frame), the covered stops are counted once, as an advisory note to close the notice and check again, because the notice says nothing about the page itself. BBC News showed 117 such stops on VoiceOver.
- "Covered" means fully covered. A partly hidden focus ring (WCAG 2.4.11 only fails full coverage, but 2.4.12 at AAA is about any) is not reported.
- Any changed pixel counts as a visible change, so an indicator that is there but too faint or too thin to see passes. Focus indicator size and contrast (WCAG 2.4.13) are not measured.
- Forced colors is Chromium's emulation, not real Windows high contrast themes.
- Only the first 25 stops are checked for a visible change, and 12 in forced colors, to bound the run time.

**Possible improvements**

- Measure the changed area and its contrast from the two screenshots the check already takes, and score them against WCAG 2.4.13.
- Report partial coverage as an advisory.
- Raise the stop limits for nightly runs.

## 4. Dialog focus traps and focus return

**What it does.** For each dialog the auditor opens, checks that focus moves into it, starts at the first control, stays inside while tabbing, closes with Escape, and returns to the control that opened it. It also finds real keyboard traps elsewhere on the page.

**How it is implemented**

- `checkDialog()` in `src/interact.ts` runs when the interaction check (`--interact` on `discover`, on by default in `auto`) opens a dialog. It reports `kb-first-focus` if focus skips the first control, tabs up to the number of controls plus two and reports `kb-focus-escapes` if focus reaches the page behind, presses Escape and reports `kb-escape` if it stays open (then tries a close button), and finally waits up to 700 ms for focus to come back to the trigger, else `kb-focus-return`. `sr-dialog-focus` is reported when a modal opens but focus stays outside it.
- Real traps: the keyboard pass notices Tab cycling through a few stops without reaching the rest, then tries Escape and Tab, and Shift+Tab three times. Only when none gets out is it `kb-trap`. A single stuck stop is also tried with Alt+Tab and Ctrl+M (the common "leave the editor" key).
- During journeys, `sequence-left-dialog` flags a step that lands outside an open modal.
- The keyboard explorer (section 6) checks dialog focus and return again with random key orders.

**What it uses.** Playwright key presses and in-page `document.activeElement` checks.

**Limitations**

- Only dialogs the interaction check or explorer actually opens are checked. Controls with names such as Delete, Send, or Sign in are never pressed, so dialogs behind them are untested.
- Native `<dialog>` lets Tab reach the browser's own buttons, which is accepted, and that can hide a real escape in some browsers.
- On the W3C ACT test cases the trap rule caught three of five examples for rule 80af7b and none of the three "standard navigation" examples (a1b64e); those two thresholds only guard against new false alarms.

**Possible improvements**

- Improve `kb-trap` on the a1b64e examples (focus that cycles inside a widget which needs arrow keys).
- Allow a test-site flag that lets the checker open dialogs behind "unsafe" names on a staging site.
- Check `inert` and `aria-hidden` on the page behind an open modal.

## 5. Focus moves to the new content after an in-app page change

**What it does.** When a link changes the address without loading a new page (a single-page app route change), checks that a screen reader user is told: focus moves to the new content, or the change is announced.

**How it is implemented.** In the interaction check (`src/interact.ts`), after a control changes `location` without a navigation, the page waits 500 ms and passes if any of these is true: focus is on a heading (`h1`, `h2`, `role=heading`), on `main`, or on an element with `tabindex="-1"`; the speech recorder saw a change inside a live region; or a live region inside a shadow root has text (Next.js announces routes that way). Otherwise it reports `sr-route-focus`. The practice page `fixtures/practice/spa-route.html` proves it in the self-test.

**Note on the wording in the feature list.** It is not only "focus moves to the heading". Focus on `main`, on a `tabindex="-1"` container, or a live announcement also passes, because all three tell a screen reader user the page changed.

**Limitations**

- Runs only in the interaction check, so `discover` needs `--interact`.
- A live region that says something unrelated still counts as "told".
- The 500 ms wait can be too short for slow route transitions.
- It is not checked inside journeys with a real screen reader, so the actual speech after a route change is not verified.

**Possible improvements**

- Check that the announced text or focused heading matches the new page's title or main heading.
- Add a journey step type for route changes so real readers verify the announcement.
- Wait for the DOM to go quiet instead of a fixed 500 ms.

## 6. Keyboard explorer

**What it does.** After the scan, presses keys in a seeded random order, the way a curious person would, and after every key checks rules that must always hold: an opened dialog takes focus, focus returns when it closes, Escape closes what is open, focus is not lost, and focus is never invisible. Every finding lists the keys that reproduce it.

**How it is implemented** (`src/explorer.ts`)

- `seeded()` is a mulberry32 random number generator, so `--explore-seed` replays exactly the same run. `pickKey()` draws three numbers per press whether it uses them or not, so a timing difference never shifts the rest of the run. Weights favour Tab, prefer Enter or Space on controls not yet pressed, and try Escape often when something is open.
- `explore()` runs in its own browser context. All non-GET requests and navigations are blocked with `context.route()` (navigations get an empty 204), popups are closed, and Enter or Space on a control with an unsafe name or an off-page link is turned into Tab.
- After each key it compares the page state before and after (open dialogs, expanded controls, active element, visibility) and reports `sr-dialog-focus`, `kb-focus-return`, `kb-escape`, `kb-focus-lost`, and `kb-focus-hidden`, each with the last 12 keys and the seed.
- Turned on with `--explore N` on `discover` or `auto`.

**What it uses.** Playwright, axe-core's selector helpers, no AI.

**Limitations**

- Random walks find shallow states well and deep ones poorly; 100 to 200 presses rarely reach a multi-step flow.
- Blocking every POST and navigation means flows that need a server round trip are not explored.
- Waits are fixed (60 ms after Tab, 350 ms after other keys), so slow pages can produce stale state.
- Findings are deduplicated by rule and element, so the same bug reached by different paths is reported once, with only the first path.

**Possible improvements**

- Steer the walk toward states not seen yet (coverage-guided exploration) instead of pure random weights.
- Shrink a failing key sequence to the shortest one that still fails, so the repro is easy to follow.
- Allow mocked responses for form posts, so flows behind a submit can be explored safely.
