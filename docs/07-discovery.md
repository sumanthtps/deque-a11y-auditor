# 7. Discover violations on a site

Discovery supplements the checkpoint runner. It scans reachable states with axe-core, walks keyboard focus, records accessibility snapshots, and exports confirmed automated rule failures. It lists axe-core incomplete checks for review. Axe best-practice findings are advisories and do not fail the run. Use an explicit journey with a native reader for announcement behavior, including status changes and the meaning of spoken labels.

```sh
npm run discover -- --url https://chatgpt.com/ --button "Log in" --ready 'input[type=email]' --report results/chatgpt-signed-out.json
```

This scans the landing page and attempts to reach the sign-in form by tabbing to Log in and pressing Enter. No account or submitted prompt is required. If the site returns an access challenge, the auditor records the state as blocked and excludes it from the violation workbook. The keyboard trace comes from the browser accessibility tree. It is distinct from VoiceOver and NVDA speech.

Try the seeded unnamed-button fixture to confirm the detection and report pipeline.

```sh
npm run discover -- --fixture-fault --report results/discovery-fixture.json
```

Open the generated HTML for screenshots and evidence, or download Excel for confirmed automation findings. Out-of-scope pages, unreachable states, meaning and quality judgments, virtual-cursor navigation, and platform-specific announcement behavior need additional coverage.

Explore more states with `--states path.json`. Each entry contains `name`, an optional final `ready` selector, and an `actions` array of role/name keyboard activations with optional readiness selectors. Example:

```json
[
  {"name":"Landing page","actions":[]},
  {"name":"Account options","actions":[{"role":"button","name":"Settings","ready":"#settings"},{"role":"tab","name":"Account","ready":"#account"}]}
]
```

Use `--max-tabs` to adjust the traversal budget. The report records a page exit, a repeat, or the cap. Repeats are marked for review because an intended modal loop can resemble a trap.

## Signed-in roles

Save a session as described in [Use separate role sessions](04-roles-and-auth.md), then pass it with the role and a selector that exists only when signed in. An expired session is reported as blocked.

```sh
npm run discover -- --url https://staging.example.com/interview --role candidate --storage-state .auth/candidate.json --landing-ready '[data-test-id=candidate-home]' --report results/candidate.json
```

Signed-in evidence is restricted by default: the report omits screenshots, selectors, and page text. With a test account and disposable data, add `--masked-evidence` to include them, which you need in order to locate each element. Input values stay masked in screenshots, but other page text and the page path remain visible.

## Page scan

Every discovery state also runs the rules in `src/speech-rules.ts`. They read the page's code and predict what a screen reader would get, so no screen reader runs; reports list them as found by "Page scan" (reports from before December 2026 called it "Screen reader scan"). What VoiceOver or NVDA actually said is listed under the reader's own name. They cover problems that the default axe-core rules do not report. Each finding names its Deque checkpoint, the fix, and how to verify the fix with a screen reader. The HTML report shows these steps, and the workbook puts them in Comments.

| Result | Meaning |
| --- | --- |
| `fail` | The page contradicts itself, such as a visible label that is missing from the accessible name |
| `advisory` | The Deque guideline lists it as a best practice |
| `needs-review` | A person must confirm it. The workbook marks Needs Review SR as Yes. It does not fail the run |
| `manual-required` | The scan found nothing for this checkpoint. This is not a pass |
| `blocked` | The scan could not read the page, so the run is reported as blocked |

Some problems appear only when the page is used. Add `--interact` to open menus and activate controls, and `--submit-empty-forms` to also submit each form empty.

```sh
npm run discover -- --url https://staging.example.com/ --interact --submit-empty-forms --report results/staging.json
```

This reports menus that open without a state, dialogs without a role or focus, and form errors that are silent or do not name a field. Use it only on a site you are allowed to test. After the page loads, the check blocks navigation, WebSocket messages, and every request other than GET, HEAD, and OPTIONS. It skips controls whose names suggest a lasting effect, such as Delete, Send, Accept, or End. An app that changes data through GET requests is not protected. The check is not available with `--storage-state`.

In an app where typing is the main action, such as a to-do list, there is little to press until something is added. So before pressing controls, the check types one entry, "Item added by the accessibility check", into the first empty text field that sends nothing to a server, and presses Enter. A field in a form with an address or a submit button is never used, and neither is a search, sign-in, name, email, phone, address, code, or payment field. What the entry brings, such as its done and delete buttons, is checked too (scanned in `npm run auto`), and the report's coverage line says when an entry was typed. Requests stay blocked as above, so the entry never reaches a server. It is gone when the page reloads, unless the app keeps it in the browser's local storage, as TodoMVC does.

Whether alternative text matches its picture, or a frame title matches its content, needs a person. The report lists each pair under Other items to review. A phrase in another language is recognized only in passages of about eight words or more, for English, Spanish, French, German, Italian, Portuguese, and Dutch, and for other scripts.

Findings show the name and role that the browser computes. They are not captured speech. To check status messages, reach them with `--states`: the scan records text that appears after the first action and reports status wording that is outside a live region. Click handlers are recognized when they come from React, a listener on the element itself, or an `onclick` attribute. A handler delegated to an ancestor is recognized only when the element has a pointer cursor. Closed shadow roots and the content of open shadow roots are not inspected by these rules.

`npm run verify:browser` checks every rule against faulty and corrected markup in `fixtures/speech.html`.

## Keyboard pass

Discovery presses Tab from the top of each page to the end and follows the steps of a manual keyboard test. It reports controls that Tab never reaches, focus that cannot be seen or is covered, focus on static or disabled elements, possible traps, an order that runs against the layout, and pages that change on focus. Menus, tab lists, and radio groups count as reached when Tab reaches one of their items, because arrow keys move inside them.

With `--interact` it also checks that Tab stays inside a modal dialog, Escape closes it, focus returns to the trigger, focus is not lost when a control disappears, row actions shown on hover also appear on focus, and single letters do not trigger actions. Controls with names such as End call or Delete are never pressed, so test those by hand.

The [keyboard guide](guides/01-keyboard.md) lists what still needs a person.

## Reading order

Discovery compares the order of neighboring blocks in the code with where they are shown. To hear the real order, let VoiceOver read the page on a Mac, or NVDA on Windows:

```sh
npm run reading-order -- --url https://staging.example.com/ --report results/reading-order.json
```

VoiceOver moves through the page one item at a time. The report lists every item in spoken order, marks each jump to something above or before the previous item, and lists everything visible that was not announced: controls, text, badges, and images. It also reports controls that were announced without a name. Use `--items` to change the limit of 200. Leave the keyboard and mouse alone while it runs.

NVDA gives no screen positions through Guidepup, so on Windows the report lists what was visible but never announced and controls announced without a name, but no jumps.

A single swapped pair is reported as a best practice. A longer reversed run, or text or an image that was not read, is for review. A skipped control fails only when the page also hides it from screen readers. The Deque guideline fails a reading order only when it changes the meaning, skips meaningful content, or reads hidden content. Content that opens after an action is not included.

## HackerRank Work login

The checked-in HackerRank case uses the public signed-out login page. It checks keyboard focus, control names and roles, and the Remember me checkbox state. It does not activate Next, single sign-on, or the free-trial link. A status message triggered by authentication is outside this case.

```sh
npm run suite -- --config cases/hackerrank-work-suite.json --output results/hackerrank-work
npm run discover -- --url https://www.hackerrank.com/work/login --landing-ready 'button:has-text("Continue with Google")' --report results/hackerrank-work-login.json
```

The readiness selector waits for the login controls to load. Use the native suite on macOS or Windows to collect VoiceOver or NVDA speech.
