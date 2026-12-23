# Architecture

```mermaid
flowchart TD
  url[Website URL] --> discover[discover: scans without sound]
  url --> order[reading-order: reads the page aloud]
  case[Test case file: expected focus and speech] --> audit[audit and suite: check expected steps]
  discover --> browser[Playwright with Chromium]
  order --> browser
  audit --> browser
  browser --> silent
  browser --> speech
  subgraph silent[Silent checks]
    axe[axe-core]
    rules[Custom screen reader rules]
    keyboard[Keyboard pass]
    interact[Interaction check, opt-in]
  end
  subgraph speech[Real screen readers]
    voiceover[VoiceOver through AppleScript]
    nvda[NVDA through Guidepup, tested on the sample page only]
  end
  browser --> map[Full-page focus order map]
  map --> sequence[Direction and context checks]
  silent --> findings[Findings and screenshots]
  speech --> findings
  sequence --> findings
  findings -. optional .-> ai[AI second opinion and vision check]
  map -. views around each step .-> ai
  ai -. advisory .-> findings
  findings --> html[HTML]
  findings --> excel[Excel]
  findings --> json[JSON]
  findings --> zip[ZIP with images]
```

| Part | Uses | Files |
| --- | --- | --- |
| Language and build | TypeScript. Node.js 24 runs `src/` directly; `tsc` builds `dist/`, which the command line tool, the MCP server and the Action run | `tsconfig.json`, `tsconfig.build.json`, `src/types.ts` |
| Browser control | Playwright. Chromium by default, Firefox and WebKit as options | `src/discover.ts`, `src/audit.ts` |
| Standard rules | axe-core | `src/discover.ts` |
| Screen reader rules | JavaScript in the page, with axe-core's name and role calculation | `src/speech-scan.ts`, `src/speech-rules.ts` |
| Keyboard pass | Playwright key presses and screenshots | `src/keyboard.ts` |
| Menus, dialogs, forms | Playwright, with outgoing changes blocked | `src/interact.ts` |
| VoiceOver | macOS AppleScript | `src/screen-readers.ts`, `src/reading-order.ts` |
| NVDA | Guidepup on Windows | `src/screen-readers.ts`, `src/reading-order.ts` |
| Accuracy | W3C ARIA-AT human results, compared on macOS and Windows runners | `src/aria-at.ts` |
| Cookies and permissions | Playwright, with a simulated camera and microphone in Chromium | `src/consent.ts` |
| Screenshots | Playwright and a small PNG writer for the borders | `src/capture.ts`, `src/png.ts` |
| Focus order map | Full-page screenshot with numbered frames and arrows | `src/focus-map.ts` |
| Sequence checks | Element positions and the page, compared step by step | `src/sequence.ts`, `src/order.ts` |
| AI checks | AI SDK with free providers, or an installed CLI; cache, batching, and parallel calls | `src/ai-models.ts`, `src/ai-recipes.ts`, `src/vision.ts` |
| Reports | HTML, `xlsx-populate` for Excel, `jszip` for ZIP | `src/reporting.ts`, `src/violations.ts`, `src/bundle.ts` |
| Test case drafts | AI SDK, optional. A person must review each draft | `src/plan.ts`, `src/planner.ts` |
| AI checks | AI SDK, optional. Second opinions on announcements | `src/ai-recipes.ts`, `src/ai-review.ts` |

Scripts decide the results. An AI review can be added to a saved report, but it never changes a result.
