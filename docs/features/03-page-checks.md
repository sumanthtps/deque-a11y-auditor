# Page checks

The checks that run on a page without a journey file: `discover` on one page and `auto` on a crawled site. All of them run inside `scanState()` in `src/discover.ts`, in this order: open the page, pass the cookie notice, wait for the page to go quiet, save or compare the accessibility tree, scan the markup (screen reader rules, then axe-core), check linked PDFs, trace Tab, run the keyboard pass, the skip link check, the zoom and reflow pass, build the screen reader lists, then the optional interaction check, AI checks, and keyboard explorer.

Back to the [feature index](README.md).

## 1. axe-core rules and an ACT rules gate

**What it does.** Runs every axe-core rule on the page, adds the auditor's own screen reader and keyboard rules, and proves those own rules against W3C's official ACT test cases in CI.

**How it is implemented**

- `scanPage()` runs the screen reader rules first (`scanSpeech()` in `src/speech-scan.ts`), because axe and screenshots can scroll or change the page. It then injects `axe.source` and runs `axe.run(document)` with all result types. Violations become failures (best-practice ones become advisories), and axe's "incomplete" results go into the Needs review list.
- The screen reader rules (`src/speech-scan.ts`, rule texts in `src/speech-rules.ts`, 74 `sr-*` rules) run as plain JavaScript in the page and use axe's own accessible name and role code, so names match what axe computes.
- **ACT gate.** `src/act-gate.ts` maps seven ACT rules to the auditor's rules (`actMap`), serves each ACT test case locally, scans it with the same `scanState()`, and counts catches, misses, and false alarms (`actScores()`). `actGate()` fails the run when a rule drops below `act-thresholds.json`. CI runs it in the `act` job of the accuracy workflow, with the ACT rules repository pinned to one commit.

**What it uses.** `axe-core` 4.14, Playwright with Chromium, the `w3c/wcag-act-rules` test cases.

**Measured** (Dec 19, 2026). Every failing example caught for visible focus (oj04fd) and label in name (2ee8b8), two of three for skip links (ye5d6e), three of five for keyboard traps (80af7b), four of six for identical link names (b20e66). None of the three standard-navigation trap examples (a1b64e) and none of the two character-shortcut examples (ffbc54), so those two only guard against new false alarms. On a separate first run, the project found 141 of 209 ACT faults where axe alone found 114.

**Limitations**

- The gate covers seven ACT rules. Most of the auditor's `sr-*` rules are proven only by the practice site, not by an independent set.
- Heuristic rules (visual headings, visual lists, vague names) can be wrong on unusual markup; the custom rules wrongly failed none of 418 correct W3C cases after fixes, but new sites have exposed mistakes before.
- A page that never stops changing is scanned as it is, with a `page-still-changing` note.

**Possible improvements**

- Map more ACT rules to the auditor's rules (for example headings, ARIA attribute rules, and image names), and raise the thresholds as rules improve.
- Fix the a1b64e and ffbc54 misses so those rules get real recall thresholds.

## 2. 200% zoom and 320 px reflow

**What it does.** Checks that the Tab order still follows what is on screen when the layout reflows: at 640 CSS pixels wide (what a 1280 px window looks like at 200% zoom) and at 320 pixels (WCAG reflow).

**How it is implemented.** `reflowPass()` in `src/keyboard.ts` changes the viewport with `page.setViewportSize()`, tabs through up to 60 stops at each width, and runs `findJumps()` on the stops. Jumps already found at full width are skipped, so only orders that break at the narrow width are reported, as `kb-reflow-order`. It stops at the first width that shows a problem and restores the viewport. Viewport zoom blocked by the meta tag is found by axe's `meta-viewport`. The practice page `reflow-flip.html` proves it.

**What it uses.** Playwright viewport resizing, the shared jump finder in `src/order.ts`.

**Limitations**

- Zoom is emulated by a narrower viewport. Text-only zoom and browser zoom with a fixed viewport are not tested.
- Only focus order is checked. Lost or clipped content, two-way scrolling, and overlapping text at 320 px (most of WCAG 1.4.10) still need a person.
- 60 stops per width, so very long pages are only partly checked.

**Possible improvements**

- Check for horizontal scrolling and for content clipped by `overflow: hidden` at 320 px.
- Compare the text visible at full width with the text reachable at 320 px, to find content that disappears.
- Add a text-spacing pass (WCAG 1.4.12) with injected CSS.

## 3. Live regions, and changes that happen without being announced

**What it does.** Finds status messages and on-screen changes that a screen reader user never hears: a toast with no live region, a live region added at the same moment as its message (many readers ignore those), and text that changed after a press (a count, a total) outside any live region.

**How it is implemented**

- `installRecorder()` in `src/speech-scan.ts` runs before the page's own scripts. It wraps `EventTarget.prototype.addEventListener` to remember which elements get click or key handlers, and a `MutationObserver` records added and changed nodes while recording is on.
- After an action, `scanSpeech()` looks at what changed. Text with status words (error, saved, 3 results, and so on) outside a live region and without focus is `sr-silent-status`; a live region that did not exist before the change is `sr-late-live-region` (`role=alert` is allowed).
- In the interaction check (`src/interact.ts`), after each control is pressed, `readMessage()` looks for a revealed message (`sr-message-silent`) and `readChange()` for changed text outside a live region (`sr-change-silent`).
- In journeys with a real reader, checkpoint 4.1.3.a checks that the expected status message was actually spoken (see [Screen reader runs](01-screen-reader-runs.md)).

**What it uses.** In-page `MutationObserver` and a patched `addEventListener`; the page sees no difference.

**Limitations**

- The status word list is English. Messages in other languages, or without those words, are not recognised as status messages.
- A live region that exists but is announced badly (too long, `aria-atomic` wrong, polite when it should be assertive) is not judged without a real reader.
- Changes inside closed shadow roots are not seen by the recorder.

**Possible improvements**

- Add status words for the page's declared language, or let a case file add its own.
- Flag live regions that receive very long or very frequent updates.

## 4. Skip links, landmarks and headings

**What it does.** Checks that a skip link really moves focus to the content, that the page has some way to bypass repeated blocks, and builds the headings, links, form fields, and landmarks lists that VoiceOver's rotor and NVDA's elements list show.

**How it is implemented**

- `skipLinkCheck()` in `src/keyboard.ts` finds up to three in-page links whose text says skip, jump, or main content. It presses Enter on each and passes if focus is now on or after the target; otherwise the next Tab must land after the target. Failures are `kb-skip-link`, including a link whose target is missing.
- `sr-no-bypass` (in `src/speech-scan.ts`) fires when the page has no skip link, no main landmark, and no heading.
- `quickNavLists()` in `src/quick-nav.ts` builds the four lists with axe's name and role code, and `quickNavFindings()` flags links that cannot be told apart out of context (`nav-ambiguous-links`). The lists appear in the report.
- Heading rules in `src/speech-rules.ts`: `sr-visual-heading` (text styled as a heading but not marked up), `sr-heading-name`, `sr-long-heading`, `sr-repeated-heading`, plus axe's heading and landmark rules.

**What it uses.** Playwright, axe-core internals (`axe.commons.text.accessibleText`, `axe.commons.aria.getRole`, `axe.utils.getSelector`).

**Limitations**

- Skip links are found by their wording in English.
- Whether headings and landmarks describe their sections needs judgment; the AI heading check helps but is advisory (see [AI](04-ai.md)).
- The lists are built from the DOM, not read from the real reader's rotor, so reader-specific filtering is not reproduced.

**Possible improvements**

- Find skip links by position (first focusable in-page link) as well as by wording.
- Read the real rotor or elements list in native runs and compare it with the built lists.

## 5. Form errors announced and linked to their field

**What it does.** Submits each form empty and checks that error messages are announced, that a message names its field or a field is marked invalid, and that each field showing an error is marked invalid and linked to its message.

**How it is implemented**

- Turned on with `--interact --submit-empty-forms` on `discover` (or `--submit-empty-forms` on `auto`). In `probeInteractions()` in `src/interact.ts`, the first submit button of each visible form is clicked while outgoing requests are blocked.
- `readSubmission()` reports `sr-form-message-silent` when the message has no live region and focus does not move, and `sr-error-not-identified` when an error message names no field and no field is marked invalid. `readFieldErrors()` reports `sr-error-not-associated` for a field with an error next to it that lacks `aria-invalid` or `aria-describedby`/`aria-errormessage`.
- If blocking the request itself may have caused the message, the finding is downgraded to Needs review.
- Without submitting, the markup scan still reports `sr-error-not-linked` for a field already marked invalid with no description.

**What it uses.** Playwright, request interception through `context.route()`.

**Limitations**

- Only empty submits. Wrong formats (a bad email, a short password) and server-side validation are not tried.
- Only the first submit button per form.
- Error wording is matched heuristically; messages far from their field may not be paired.

**Possible improvements**

- Fill fields with deliberately invalid values per input type and check the messages again.
- Verify with a real reader that moving to the field announces the error.

## 6. Pressing every control to check the screen reader reports what changed

**What it does.** Opens menus, presses buttons, tabs, and disclosure controls, and checks that whatever changed is exposed: `aria-expanded` on panels that open, an ARIA state when the look changes, focus handled when a control removes itself, messages announced, and dialogs handled (see [Focus and order](02-focus-and-order.md)).

**How it is implemented** (`probeInteractions()` in `src/interact.ts`)

- Runs in its own browser context with outgoing changes blocked. It is on by default in `auto` and turned on with `--interact` in `discover`.
- Candidates are visible buttons, `role=button`, and in-page links or links with click handlers (React handlers are found through `__reactProps`). With `openStates` (on in `auto`), tabs, switches, comboboxes, menu items, elements with `aria-expanded` or `aria-haspopup`, `summary`, and clickable elements with no role (a click handler, or a pointer cursor that the parent does not share) count too, and controls that look alike (same tag, role, classes, parent, and name apart from numbers) are pressed once. Anything whose name matches the unsafe list (delete, send, pay, sign in, submit, and so on) is never pressed. At most 60 controls per page (`triggerLimit`).
- With `openStates`, the controls inside a menu, dialog, or panel that a press opened are pressed too, each from a fresh page with the opener pressed again: at most 8 for each opener (`innerLimit`) and 40 for each page (`innerTotal`).
- After each press it reports `sr-opened-silently` (a panel opened, or content shown in place without replacing other content, with no `aria-expanded` on what opened it), `sr-state-not-updated` (a class such as `active` or `selected` flipped with no ARIA state change), `sr-message-silent`, `sr-change-silent`, `sr-route-focus`, and `kb-focus-lost` (confirmed with a second press from the keyboard, because a mouse click can lose focus where Enter does not). `checkHoverRows()` adds `kb-hover-only` for row actions shown on hover but not on focus.
- With `openStates` (on in `auto`), each opened panel is scanned again as its own state.
- After the presses, each drop-down list (up to 10) is moved to its next option with the Down arrow, keyboard only and with the screen reader off, as checkpoint 3.2.2.a says. If the page tries to load another page (the load is blocked, so the scan stays in place) or focus jumps away, it reports `sr-change-on-input`: a failure, or Needs review when the list's label or description mentions the jump.
- `sr-opened-silently` (for a pressed control), `sr-state-not-updated`, `sr-message-silent`, and `sr-change-silent` record the control that was pressed (`pressedTarget`) and the message that appeared. In `auto`, VoiceOver or NVDA then presses that control again and listens (see [screen reader runs, section 6](01-screen-reader-runs.md#6-listening-at-tab-stops-and-after-presses-and-the-readers-setup)): if it announced the change, the finding is dropped; if it said nothing about it, the finding becomes a failure with what it said.

**What it uses.** Playwright, request blocking, the speech recorder.

**Limitations**

- The 60-control limit and the unsafe-name list leave controls untested; the evidence says how many, and how many look-alike controls were skipped.
- The scan itself decides from DOM and ARIA state. What a real reader said after the press is checked only in `auto`, on the pages the reader reads, for up to 10 of these findings a page.
- Only one press per control; toggles are not pressed twice to check the state goes back.

**Possible improvements**

- Press toggles twice and check the state returns.
- Raise the limit for nightly runs and let a test site allow-list "unsafe" names.
- Replay the pressed controls with the virtual reader on Linux too, where no real reader runs.

## 7. Voice Control names, high contrast focus, language and right-to-left pages

**What it does.** Four smaller checks that come from how people use assistive technology beyond screen readers.

**How it is implemented**

- **Voice Control names** (`sr-voice-control-name`, advisory). In the label-in-name check in `src/speech-scan.ts`, a name that contains the visible label passes WCAG 2.5.3, but if it does not start with the label, saying "click Save" with Voice Control on a Mac, iPhone, or iPad may not work, so it is listed.
- **High contrast focus** (`kb-no-indicator-forced-colors`). The keyboard pass switches Chromium to `forcedColors: "active"` and checks whether the focus outline or border survives; see [Focus and order](02-focus-and-order.md).
- **Language** (`sr-language-page`, `sr-language-part`, `sr-language-name`). The page's `lang` is compared with a guess of the language of its text. Passages in another script (Cyrillic, Devanagari, Hebrew, Thai, Greek, and others) under a Latin-language `lang`, passages that look like another language, and accessible names in another script without `lang` are flagged, because the reader would use the wrong voice.
- **Right-to-left** (`sr-direction`). Text that is more than 60% Arabic, Hebrew, Syriac, or Thaana letters, laid out left to right with no `dir`, is flagged, because numbers and punctuation then come out in the wrong order.

**What it uses.** In-page Unicode script regular expressions, axe's name computation, Chromium forced-colors emulation.

**Limitations**

- Language guessing for passages in the same script works on longer text only and on a limited set of languages; short phrases are skipped.
- Forced colors is an emulation; real Windows contrast themes can differ.
- The Voice Control check is advisory by design, and it uses the same visible-label heuristic as label-in-name.

**Possible improvements**

- Use a proper language-identification library for passages in Latin script.
- Check that `dir="rtl"` pages also mirror focus order (the jump finder already handles right-to-left rows).

## 8. Sign-in fields and CAPTCHA alternatives

**What it does.** Checks WCAG 3.3.8 (accessible authentication): pasting into password and code fields works, sign-in fields say what they are with `autocomplete`, and a sum or "type the characters" test has another way past it.

**How it is implemented** (end of `scanSpeech()` in `src/speech-scan.ts`)

- Sign-in fields are password inputs and inputs whose name, id, autocomplete, or label says user name, email, one-time code, and so on.
- **Paste.** A synthetic `ClipboardEvent("paste")` with test digits is dispatched on each field. If the page cancels it and no field in the form took the text, it is `sr-paste-blocked`. A one-time-code widget that cancels the paste but spreads the digits over its boxes passes. Field values are restored afterwards.
- **Autocomplete.** Password fields need `current-password` or `new-password`; others need `username`, `email`, `one-time-code`, or `webauthn` (`sr-autocomplete-missing`).
- **Cognitive test.** A form label or legend that asks to solve a sum or copy shown characters, with no button or link offering audio, a code by email, a passkey, or "another way", is `sr-cognitive-test`.

**What it uses.** In-page DOM and synthetic events only. No real sign-in is attempted.

**Limitations**

- Image CAPTCHAs and third-party widgets (reCAPTCHA, hCaptcha) inside iframes are not recognised.
- The puzzle and alternative wording is English.
- A synthetic paste is not a real paste; a page that checks `isTrusted` behaves differently.

**Possible improvements**

- Recognise common CAPTCHA providers by their iframe sources and check for their audio or accessibility options.
- Use Playwright's clipboard permission to perform a real paste in Chromium.

## 9. Accessibility tree snapshots

**What it does.** Saves the page's accessibility tree (roles, names, states) and lists every line that changes on later runs, such as a button that lost its name or a heading that changed level.

**How it is implemented.** `src/aria-snapshot.ts`: `ariaTree()` calls Playwright's `locator("body").ariaSnapshot()`, which writes the tree as YAML. `checkAriaSnapshot()` saves it on the first run or with `--update-aria-baseline`, and otherwise compares it with `lineDiff()`, a longest-common-subsequence line diff. Line endings are normalised so Git on Windows does not cause false changes. Changes go into the Needs review list as `aria-tree-changed` (first 60 lines). Use `--aria-baseline file.yml` on `discover` or `--aria-baselines folder` on `auto`. The practice pages' trees are committed in `fixtures/practice/snapshots`.

**What it uses.** Playwright's ARIA snapshot.

**Limitations**

- Any change is reported, including intended content changes, so dynamic pages (dates, counts, ads) are noisy.
- The diff is line based; a moved block shows as removed and added.
- Playwright's snapshot is its own view of the tree, close to but not the same as each browser's platform accessibility API.

**Possible improvements**

- Let a baseline mark lines as dynamic (regular expressions), as Playwright's own snapshot assertions allow.
- Classify changes (name lost, role changed, level changed) so the important ones stand out.

## 10. Linked PDF checks with veraPDF

**What it does.** Checks up to three same-site PDFs linked from each page against PDF/UA with the free veraPDF command line tool.

**How it is implemented.** `src/pdf-check.ts`: `pdfLinks()` collects same-site PDF links, `checkPdfs()` checks each with a HEAD request, downloads it with GET through Playwright's `page.request` (no redirects followed, at most 30 MB) into a temporary folder, and runs `verapdf --format json --flavour ua1`. Failing files become `pdf-not-accessible` findings with the first failed clauses. On Windows, veraPDF is a `.bat` file, so `commandLine()` quotes every part for `cmd.exe`. `A11Y_VERAPDF` must be a plain path; shell characters are refused.

**What it uses.** veraPDF (not bundled), Playwright's request API, Node's `execFile`.

**Limitations**

- **veraPDF is not installed on the CI runners**, so in CI the report says the PDFs were not checked. The check only runs where someone has installed veraPDF.
- PDF/UA machine checks cannot judge reading order, alt text quality, or whether tags match the content.
- Only three PDFs per page, and only same-site links.

**Possible improvements**

- Install veraPDF in the CI jobs (it is a Java tool with a headless installer) so linked PDFs are checked there too.
- Make the per-page limit configurable.

## 11. Screen reader topics from the team's KT sessions

**What it does.** Adds a check for each screen reader topic in the KT sessions (`docs/a11y-kt-sessions`) that the auditor did not check, or checked only in part. Most of these findings are Needs review: they point a person at the right place, and the person decides.

| Topic (KT session) | Rule | What is found | What still needs a person |
| --- | --- | --- | --- |
| Placeholder as the only label (5, 6, 13) | `sr-placeholder-label` | A text field whose only visible label is its placeholder: no `<label>`, no `aria-labelledby` text, and no short text just before it. | The team's rule accepts an icon that makes the purpose clear, so a search box with a magnifier icon can pass. |
| Struck-through text (7, 13) | `sr-strikethrough` | Text struck through with CSS only, outside `<del>`, `<s>`, or `<strike>`, with no hidden words and no nearby word such as "was" or "old". | Whether the strike carries meaning. |
| Who wrote a message, and what a reply answers (13) | `sr-layout-relation` | Three or more stacked siblings placed on two sides (chat bubbles) or indented by different amounts (replies), where the text does not say who wrote each one, such as "Ana:", or that it is a reply. | Whether the layout carries that meaning at all. |
| Data tables without headers | `sr-table-headers` | A table with no `th`, `columnheader` or `rowheader` whose thead or bold first row looks like headers, or that is a grid of figures: at least three rows of three or more cells, with most cells past the first row and column being numbers (the UW Accessible University enrolment table). | Whether the table holds data or only lays out the page. |
| Images of text (2, 13) | `sr-image-of-text` | An image that is the only content of a heading, link, button, or label, with two or more words of alt text. Following 1.4.5.a, it is skipped when the same words are on the page as real text, for logos, badges and ratings (also when the file name says logo), for JPEG files, which are photographs, and for photos described as a scene (more than ten words, or words about people and places). Logo links home are skipped. | Whether the image really shows text, and whether the text must look that way. Other images of text are not found. |
| Carousels and tickers without a pause button (4) | `sr-moving-no-pause` | An animation running longer than five seconds on text or pictures, or a carousel set to play by itself (`data-bs-ride`, `data-ride`, `data-autoplay`), with no Pause, Stop, or Play control next to it. | Movement driven by scripts that is not a CSS animation and has no autoplay attribute. |
| Messages that vanish too soon (4, 5) | `sr-message-brief` | In the interaction check, a message that appears after a press and disappears within `A11Y_MESSAGE_SECONDS` seconds (default 5). | Whether the information is also available somewhere else, which the axe Auditor counts as a pass. |
| Same control named differently on different pages (6) | `sr-inconsistent-name` | In `auto`, a link to one address in the repeated header, navigation, or footer, or a control with one `id` or `data-testid`, that has no name in common on two pages. Following 3.2.4.a, names that hold each other as whole words agree ("Home" and "Home page"), links in the content and links to a place on the same page (skip links) are not compared, and counts in names are ignored. | Controls with no shared address or id. |
| Audio with no transcript | `sr-no-transcript` | An `audio` player on screen when no link, button, or heading on the page names a transcript (1.2.1.a). Reported at most once a page. | Whether the transcript is complete and matches the audio. |
| Audio or video with nothing that says what it is | `sr-media-unnamed` | A `video` or `audio` element (on screen, or inside a player that is) with no name or title, and no caption, heading, or sentence within eight levels around it (players nest the element deeply), no titled player wrapper, and no heading or sentence just before it, stopping at the main region. The page's own `h1` does not count. Following 1.1.1.h, any of those identifies the clip. | Whether the nearby text really names the clip. |
| Instructions that rely on shape, place, or sound | `sr-sensory-only` | Text of up to 240 characters telling people to press, choose, or use something by its shape ("the round button") or place ("on the right", "right-hand side"), or to wait until they hear a beep, tone, or chime (1.3.3.a and 1.3.3.b). Words such as "below" alone are left out, and so is an instruction that also names the control, with a quoted label or words such as "says" or "labelled". | Other wordings, and whether the instructions also name the control. |
| Form fields shown only by a faint border | `sr-control-boundary` | An empty text field, or a check box or radio button drawn by the page (`appearance: none`), whose border has under 3:1 contrast with the background around it. Following 1.4.11.a, it is skipped when the field holds a value or a placeholder of 4.5:1, when its fill stands out at 3:1, when a shadow or background image may draw the edge, and when the border is the browser's own default. | Borders drawn with shadows or images, icons, and sliders. |
| Repeated navigation in a different order on different pages (6) | `sr-inconsistent-navigation` | In `auto`, the links inside navigation regions (`nav`, `role=navigation`) of two pages, compared on the destinations both pages have. Following 3.2.3.a, links can be added or left out, the current page (often plain text in its own menu) and any destination linked twice on a page (a breadcrumb and the menu) are left out, and at least three shared links must be out of order. Footer links outside a navigation region are not compared, since legal links and notes can change with the page. | Search fields and other repeated components that are not links. |
| Only one way to find a page (6) | `sr-one-way` | In `auto`, when three or more pages were visited, each has a menu of at least five repeated links, and none has a search field or a link to a site map or A to Z index. | Related links, tables of contents, and pages the crawl did not reach. |
| Badges and coloured dots (5, 13) | `sr-silent-indicator` | A small round coloured dot inside a control whose name and state say nothing about it, or a count badge whose control name does not say what the number counts. | Indicators outside controls, and whether a name that mentions the dot is clear. |
| Alt text quality (1) | `sr-alt-redundant` (advisory) | Alt text that starts with "image of" or "picture of", or repeats the figure's caption. | Whether the alt text fits the image. The AI alt-text check stays advisory. |
| Long alt text | `sr-alt-long` (needs review) | Alt text over 150 characters, or over 100 when the image names a link or button, since it is read in full each time. | Whether the image really needs that much text, or a short name plus a description in the page. |
| CAPTCHA | `sr-captcha` (needs review) | An image, canvas or frame named or sourced as a CAPTCHA, with whether it has a text alternative and an audio or other option next to it (checkpoint 1.1.1.g). | Whether the text says what the CAPTCHA is for, and whether the other option works. |
| Colour alone | `sr-colour-only` (needs review) | Text that points to items by colour alone, such as "required fields are in blue" (checkpoint 1.4.1.a). | Whether the items are also marked another way. |
| Skip link before the menu | `sr-no-bypass` (needs review) | A skip link that lands before at least 5 links with no heading or main region after it, so the page's own menu cannot be skipped. | Whether another way to bypass the menu exists. |
| Link purpose in context (4, 13) | `sr-link-no-context` (failure) | A vague link ("read more", "here") with no words around it in its sentence, list item, or table cell, no description, and no heading in its article or section. Vague links with context stay `sr-link-purpose`, Needs review, with the context quoted. | Whether that context says where the link goes. |
| Page titles (4, 13) | `sr-route-title`, `sr-repeated-title` | An app page change that keeps the old title, and, in `auto`, one title on two addresses whose main headings differ, or that have no headings at all. | Whether a title describes its page. |
| Tooltips (3, 6) | `kb-tooltip-focus`, `sr-tooltip-not-linked` | In the interaction check, a tooltip that appears on hover but not on keyboard focus, or that the control does not reference with `aria-describedby`; in the markup scan, a visible `role="tooltip"` that nothing references. | Native `title` tooltips are not checked. |
| Shortcuts on screen reader keys (3) | `kb-sr-shortcut`, `kb-shortcut` | The interaction check presses Control+Option (Alt) with A, U, H, Space, Right Arrow, and Down Arrow. A page that reacts has a shortcut that VoiceOver or NVDA keeps for itself. Access keys are reported with the VoiceOver command they collide with on a Mac, and with Alt+D, E, or F on Windows. | Other key combinations, and screen reader settings that change the keys. |
| Charts (10) | `sr-chart-data` | A canvas larger than 100 by 60 pixels with no name and no fallback content, and an SVG chart from a known chart library with no table or data description near it. | Whether the name and table give all the values. |
| Captions (1, 10) | `sr-captions-incomplete` | A captions file that cannot be loaded, is empty, ends before 70% of the video, or shows captions for less than 30% of it. | Whether the captions are accurate and in time with the speech. That still needs a person to watch the video. |

**How it is implemented.** The markup checks are in `collect()` in `src/speech-scan.ts`. The interaction checks are in `src/interact.ts`: `checkTooltips()`, the screen reader key presses after the single-key shortcuts, and the message timing and title check after each press. Captions are read by `src/media-check.ts`, and pages are compared by `src/site-checks.ts` once `auto` has scanned them all, so those two findings have no screenshot. Each markup rule has a faulty and a corrected example in `test/verify-speech.ts`. The interaction rules have planted bugs on the practice site (`brief-toast.html`, `spa-title.html`, `tooltip-hover-only.html`, `reader-shortcut.html`). The page comparison and captions rules have unit tests (`test/site-checks.test.ts`, `test/media-check.test.ts`).

**Limitations**

- These checks are proven on planted bugs and small examples, not yet on real sites, so expect some false alarms. That is why most are Needs review.
- The comparison between pages runs only in `auto`, which scans several pages. `discover` scans one page.
- Captions are read only from `<track>` files of `<video>` elements on the page. Players embedded from another site, such as YouTube, are not checked.
- A captions file that cannot be downloaded without signing in is reported as not loaded.
