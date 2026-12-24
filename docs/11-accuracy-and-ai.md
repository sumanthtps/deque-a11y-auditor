# 11. Measure accuracy and use the AI checks

## Compare with what people heard

The [W3C ARIA-AT project](https://aria-at.w3.org) has people run test pages with real screen readers and record what was spoken, then judge each expectation, such as "Role 'checkbox' is conveyed". `npm run aria-at` repeats every Tab and Shift+Tab scenario that has a final human result, with this project's own speech capture, and compares:

- **Capture**: how many words of the human output the automated capture also holds.
- **Phrase checks on the human output**: the same kind of phrase matching that this project uses for control checks, applied to what the person heard. This shows how good phrase matching is as a judge, apart from the capture.
- **Phrase checks on the capture**: the whole automated path against the human verdict.
- **AI checks on the capture**: the same, with the AI judge below, when it is set up.

```sh
git clone https://github.com/w3c/aria-at ../aria-at
npm run aria-at -- --aria-at ../aria-at --plans checkbox,switch
```

Run it on a Mac with VoiceOver or on Windows with NVDA, set up as in [step 1](01-setup.md). `--at` chooses the reader when the platform does not, `--limit` runs fewer scenarios, and `--reports` replays results saved earlier with `--save-reports`. The run writes `results/aria-at/<reader>.json` and a Markdown table, and adds the table to the job summary in GitHub Actions.

The [Screen reader accuracy workflow](../.github/workflows/screen-reader-accuracy.yml) runs it on both readers for pull requests that change the code, every Monday, and on demand. It pins the ARIA-AT tests to one commit, so numbers stay comparable. Update `ARIA_AT_REF` to measure newer tests.

### Limits

- Only Tab and Shift+Tab scenarios are compared. Browse-mode and VoiceOver cursor commands are not.
- The automation uses Chromium. ARIA-AT's NVDA results use Chrome, and most of its VoiceOver results use Safari, so some VoiceOver differences come from the browser.
- VoiceOver usage hints, such as "You are currently on a button", are left out of the comparison.
- Assertions about mode switches and the ability to edit text are not judged by phrase checks.

## AI checks

The AI checks are optional, and the scripted results never depend on them. Choose a provider with `A11Y_AI_PROVIDER`, and a model with `A11Y_AI_MODEL` if you want another than the default. The speech checks send only announcement text and expectations. The vision check, which you turn on with `--vision`, also sends cropped screenshots of the page, so use it only on pages you may share with that provider, or with Ollama or a CLI on your own computer. Credentials are never sent.

| Provider | `A11Y_AI_PROVIDER` | What you need | Default model |
| --- | --- | --- | --- |
| Ollama on your computer, free | `ollama` | [Ollama](https://ollama.com) running, and `ollama pull qwen2.5:7b`. `OLLAMA_HOST` if it is not on this computer | `qwen2.5:7b` |
| Google Gemini, free tier | `gemini` | `GEMINI_API_KEY` from Google AI Studio | `gemini-2.5-flash` |
| Groq, free tier | `groq` | `GROQ_API_KEY` from the Groq console | `llama-3.3-70b-versatile` |
| An AI command line tool you already use | `cli:claude`, `cli:gemini`, `cli:codex`, or `cli:ollama` | The tool installed and signed in. No API key | The tool's own default |
| Vercel AI Gateway | `gateway` | `AI_GATEWAY_API_KEY`, and a gateway model ID in `A11Y_AI_MODEL` | none |

With no provider set, `npm run ai-review` and `--vision` use `auto`: the first of Claude Code, Codex, and Gemini CLI that is installed, then Ollama if it is running.

For a command line tool, the prompt goes in on standard input and the JSON answer is read from its output: `claude -p` for Claude Code, `gemini` for Gemini CLI, `codex exec -` for Codex, and `ollama run <model> --format json`. Screenshots for the vision check go to Claude Code as files for its Read tool, to Codex with `-i`, to Gemini CLI as `@file`, and to `ollama run` as paths in the prompt (with a vision model). Set `A11Y_AI_CLI` if the command has another name or path. When the tool is missing, the AI step is skipped with a message and everything else runs.

```sh
# On a Mac where Claude Code is installed and signed in
A11Y_AI_PROVIDER=cli:claude npm run ai-review -- results/voiceover.json

# With Ollama
ollama pull qwen2.5:7b
A11Y_AI_PROVIDER=ollama npm run aria-at -- --aria-at ../aria-at --plans checkbox

# Judge a saved run again, without a screen reader
A11Y_AI_PROVIDER=cli:claude npm run aria-at -- --rejudge results/aria-at/nvda.json
```

| Recipe | What it does | Where |
| --- | --- | --- |
| Judge speech | Decides for each expectation whether an announcement conveys it, accepting each reader's own wording, such as "tick box". The accuracy run sends a few scenarios per request, to stay within free limits | `judgeSpeech` and `judgeSpeechBatch` in `src/ai-recipes.ts` |
| Review an announcement | Says whether someone who cannot see the page could tell what a control is and does, lists problems, and suggests a better announcement | `reviewAnnouncement` |
| Review a report | Runs both on the speech checks of a saved audit report and adds `aiReview` to each | `npm run ai-review -- results/nvda.json` |
| Vision check | Looks at the focus order map around each step and its neighbours, and compares it with what was announced: visible label not in the name, visible text never announced, a move that looks out of order, an unnamed visible group | `npm run audit -- --vision`, or `npm run vision -- results/nvda.json` |
| Draft a test plan | Turns a written QA case into a draft plan for a person to review, as in [step 2](02-authoring.md) | `npm run plan` |

An AI answer never changes a result. It is a second opinion for the person who reviews an inconclusive or failed check. The accuracy run measures how often the judge agrees with the people who recorded ARIA-AT results, so you can decide how far to trust it.

In GitHub Actions, the accuracy workflow judges the captured speech in a separate Linux job, with the free `qwen2.5:7b` model in Ollama on the runner, so the AI checks need no account or key. To use another provider there, add the repository variables `A11Y_AI_PROVIDER` and `A11Y_AI_MODEL`, and a secret such as `GEMINI_API_KEY`. Free tiers limit requests per minute and per day, so a run sends several scenarios per request and spaces requests out, and a request that fails leaves those scenarios without an AI answer. GitHub Models, which used to be free in GitHub Actions, was retired in July 2026.

### Speed

Answers are cached in `.cache/a11y-ai` (or `A11Y_AI_CACHE`), keyed by the model, the prompt, and the screenshots, so a rerun on an unchanged page makes no AI calls. Several items go in one request (`--ai-batch` for the accuracy run, `--vision-batch` for vision), up to `A11Y_AI_CONCURRENCY` requests run at once, every answer is checked against a JSON schema with one retry if it does not fit, and each call has a time limit.
