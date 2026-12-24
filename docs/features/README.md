# How each feature is implemented

One file per feature area. For every feature, each file explains what it does, how it is implemented (with the main source files and functions), what it uses, its known limitations, and possible improvements. Everything is written from the code, workflows, and measured results on `main` as of Dec 20, 2026, with the run comparison, guided checks and MCP sign-in added on Dec 21. Where a feature differs from how it was first described, the file says so in a "Note on the wording" or "Correction" paragraph.

| Area | Features |
| --- | --- |
| [Screen reader runs](01-screen-reader-runs.md) | Real VoiceOver on Mac and NVDA on Windows in CI; virtual screen reader lane; W3C ARIA-AT accuracy checks, with an NVDA vs VoiceOver diff; speech-settled waits; interviewer and candidate sign-in and journeys that switch roles; listening at Tab stops and after presses, and the reader's setup |
| [Focus and order](02-focus-and-order.md) | Sequence-aware order checks and an order baseline diff; numbered full-page focus map; hidden or off-screen focus; dialog focus traps and focus return; focus after an in-app page change; keyboard explorer |
| [Page checks](03-page-checks.md) | axe-core rules and an ACT rules gate; 200% zoom and 320 px reflow; live regions and silent changes; skip links, landmarks and headings; form errors; pressing every control; Voice Control names, high contrast focus, language and right-to-left; sign-in fields and CAPTCHA alternatives; accessibility tree snapshots; linked PDFs with veraPDF; screen reader topics from the KT sessions |
| [AI](04-ai.md) | Free AI second opinion with batching, caching and parallel calls; vision check; rubric for each checkpoint; AI judgment checks for alt text, labels, link purpose and headings |
| [Reports](05-reports.md) | Accessible HTML report, plus Excel and JSON; suggested fixes, reasons and waivers; findings grouped by component; trend chart; coverage map; run video with captions; comparing two runs (new, fixed, still open); guided yes or no checks |
| [CI and ways to run it](06-ci-and-ways-to-run-it.md) | Changed-only audits and a nightly sweep; sharding; practice site self-test, in a browser and inside Electron; AI review on each pull request; MCP server (with run comparison and sign-in), command line tool and GitHub Action; Electron desktop apps |

## Corrections to the original feature list

- **GitHub Models** is not an AI provider here. It was retired in July 2026 and is not in the code; the free options are Ollama, the Gemini and Groq free tiers, and installed AI command line tools.
- **The CLI is not on npm yet.** It runs from GitHub with `npx github:sumanthtps/deque-a11y-auditor`; publishing waits for an npm account and a version.
- **The AI pull request review never blocks a merge.** "Strict" describes its prompt; only its calibration job can fail.
- **Real screen readers in CI run the bundled sample journey only**, because `cases/suite.json` has two cases, both on `fixtures/candidates.html`.
- **Linked PDF checks do not run in CI**, because veraPDF is not installed on the runners.
- **"Focus moves to the heading"** also passes when focus moves to `main` or a `tabindex="-1"` container, or the change is announced in a live region.
- **The coverage map** lists WCAG 2.2 success criteria, not Deque checkpoint numbers.

For the overall design, see the [architecture guide](../guides/architecture.md). For measured accuracy, see [accuracy and limits](../guides/12-accuracy-and-limits.md).
