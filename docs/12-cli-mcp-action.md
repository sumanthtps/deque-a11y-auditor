# Command line tool, MCP server, and GitHub Action

The auditor has three front doors. All three run the same scripts, so a result is the same whichever door you use.

| Door | For | Start it with |
| --- | --- | --- |
| Command line tool | people, scripts, local runs | `npx deque-a11y-auditor discover --url https://example.com` |
| MCP server | AI assistants such as Claude Code, Claude Desktop, Cursor, and Codex | `npx deque-a11y-auditor mcp` |
| GitHub Action | CI in any repository, on Linux, macOS (VoiceOver), and Windows (NVDA) | `uses: sumanthtps/deque-a11y-auditor@main` |

Verdicts always come from the scripted checks. An assistant using the MCP server starts runs, or drives a live session step by step, and reads the results; it does not decide pass or fail. Its own notes are saved as advisory or needs review.

## Command line tool

The package is not on the npm registry yet, so `npx` installs it from GitHub:

```bash
npx --yes github:sumanthtps/deque-a11y-auditor doctor
npx --yes github:sumanthtps/deque-a11y-auditor discover --url https://example.com
```

npm builds the tool from its TypeScript source while it installs, so the first run takes a little longer. With npm 12 or later, add `--allow-git=all` after `--yes`, because npm 12 installs a package from GitHub only when you allow it.

From a clone, after `npm ci` and `npx playwright install chromium`, use `node src/cli.ts` the same way, or `npm link` once to get the `deque-a11y-auditor` and `a11y-auditor` commands. `npm ci` also builds `dist/`, which those commands run; after you change the source, `npm run build` updates it. `npm run typecheck` checks the types of the source and the tests.

| Command | What it does |
| --- | --- |
| `discover` | Scan one page: axe-core rules, keyboard and focus checks, speech rules |
| `audit` | Run one test case with VoiceOver, NVDA, the virtual reader, or browser only |
| `suite` | Run every case in a suite file and merge the reports |
| `auto` | Crawl a site, press each page's controls, let VoiceOver or NVDA read the pages, and list each issue once ([automatic mode](10-automatic-mode.md)) |
| `reading-order` | Read a page start to end with VoiceOver or NVDA |
| `agent` | The AI explorer: a model chooses what to open, type and press on each page and which pages to visit, with the screen reader on, and it saves the report, `results.json` and `explorer.json` ([agent-first guide](13-agent-first.md)) |
| `selftest` | Scan the practice site, where every page has a planted bug |
| `compare` | Compare two runs: findings that are new, fixed, and still open ([reports guide](05-reports-and-exports.md#compare-two-runs)) |
| `report`, `plan`, `auth`, `sign-in`, `aria-at`, `ai-review`, `vision` | As in the other guides |
| `mcp` | Start the MCP server |
| `doctor` | Check Node, the browser, whether VoiceOver can be controlled with AppleScript (Mac) or NVDA is installed (Windows), the AI settings, which `.env` file was read, and `.env` settings that do not work together. `doctor --sign-in` also signs in as the interviewer from `.env`, in a browser, to show that the account works |

Each command takes the options its guide describes, and reads `.env` from the folder you run it in (a value set in your shell wins). The exit code is 0 when nothing failed, 1 when the run found failures, and 2 when it could not finish.

### Putting it on npm

Publishing needs an npm account, so it is a step for the repository owner:

1. Remove `"private": true` from `package.json`, and pick a version.
2. Run `npm login`, then `npm publish --access public`.
3. After that, `npx deque-a11y-auditor ...` works without `github:`.

## MCP server

The server talks over standard input and output. It offers 25 tools and a prompt, and each audit it runs writes a `results.json`. The tools that run a whole audit in one call:

| Tool | What it does |
| --- | --- |
| `audit_page` | Scan one page (as `discover`) and return counts, top findings, and the report path. With `role`, sign in first |
| `run_test_case` | Run a case file with `browser-only`, `virtual`, `voiceover` (macOS), or `nvda` (Windows). With `role`, sign in first; a case with a `roles` list signs its roles in by itself |
| `reading_order` | Read a page with VoiceOver or NVDA and check the order. With `role`, sign in first |
| `compare_runs` | Compare an earlier run with a later one: findings that are new, fixed, and still open, and a report with the new ones marked |
| `sign_in_status` | Show which sign-in environment variables are set (names only, never values), `BASE_URL`, and whether a saved interviewer session exists |
| `list_findings` | List the findings in a saved report, filtered by result, with each finding's guided check and its answer |
| `explain_rule` | Explain a rule id: the Deque checkpoint, how to fix it, and how to check the fix by hand |
| `list_runs` | List the runs the server saved |
| `selftest` | Run the practice site and report how many planted bugs were caught |
| `get_results` | Read a run's `results.json` a section at a time: summary, issues, components (what the reader said at each control), reading order, steps, what needs a person |
| `get_app_context` | Read the app context file: what the app and each page are for, the flows, and what never to open or press |

The tools that let the assistant run the audit itself, one step at a time, with the browser and the screen reader kept open between steps: `start_session`, `list_controls`, `press_key`, `focus_control`, `activate_control`, `type_text`, `listen`, `read_page`, `scan_page`, `screenshot`, `note_finding`, `list_links`, `reset_page` and `end_session`. The prompt `audit_with_screen_reader` holds the loop. They are described, with their limits, in the [agent-first guide](13-agent-first.md).

`audit_page`, `run_test_case`, and `reading_order` return the same summary: the exit code, the report and evidence paths, the `results` path for `get_results`, counts by result, the checkpoints that did not pass, up to 15 top findings, `guidedChecks` (how many findings have a guided check, how many are answered, and how many answers found a problem; see the [reports guide](05-reports-and-exports.md#guided-checks)), and the end of the run's output. These three tools are marked as not read-only, because with `role` they sign in and submit a form.

### Compare two runs from an assistant

`compare_runs` takes `baseline` and `current`, each an evidence `.json`, a `suite.json`, or a run folder that an earlier tool call returned (`evidence` or `folder` in its answer), inside the results folder or the project folder. It writes `compare.json` and `compare.html` into a new run folder and returns:

- `meaning`: one line, such as "2 new, 1 fixed, 5 still open across 1 journey."
- `counts`: `new`, `fixed`, `open`, `newFailures`, and how many journeys were compared, not compared because a run did not finish, or found in only one run.
- `journeys`: each page or journey with its counts, and `new` and `fixed`: the findings themselves, up to `limit` (default 20) each.

For example: "Audit https://staging.example.com/ again and compare it with the run from this morning."

### Signed-in pages from an assistant

The server signs in as the interviewer or the candidate the same way the command line does ([roles guide](04-roles-and-auth.md)): from environment variables only. No tool takes a password or an email, and the server never returns their values: errors name a missing variable, `sign_in_status` reports each one as set or not set, and as a last guard any credential value that reached a run's output is replaced with the variable's name before the assistant sees it.

| Input | On | Meaning |
| --- | --- | --- |
| `role` | `audit_page`, `run_test_case`, `reading_order` | `interviewer` or `candidate`. The server signs in first: the interviewer from `HR_INTERVIEWER_EMAIL` and `HR_INTERVIEWER_PASSWORD`, reusing the saved session while it works; the candidate by entering `HR_CANDIDATE_NAME` and `HR_CANDIDATE_EMAIL` on the interview link, which is then the `url` |
| `landing_ready` | `audit_page`, `reading_order` | Needed with `role`: a CSS selector that exists only when signed in, so a run on an ended session is reported as blocked, not as results |
| `masked_evidence` | `audit_page`, `reading_order` | Keep screenshots, selectors and page text in the report, with typed values masked. Only for a test account; without it, signed-in reports keep restricted evidence |
| `ready` | `run_test_case` | A selector to wait for before the first step |

With `BASE_URL` set, `url` can be a path such as `/your/interviewer/page`. A case file with a `roles` list needs neither `role` nor `url`: each role signs in from its own `signIn` entry, and the server checks first that the variables those roles need are set.

The variables must be in the environment the assistant starts the server with. Keep the values out of files you commit:

**Claude Code.** A project `.mcp.json` can name the variables and leave the values in the shell that starts `claude`, because Claude Code expands `${VAR}` in a server's `env`:

```json
{
  "mcpServers": {
    "a11y-auditor": {
      "command": "npx",
      "args": ["--yes", "github:sumanthtps/deque-a11y-auditor", "mcp"],
      "env": {
        "BASE_URL": "${BASE_URL}",
        "HR_INTERVIEWER_EMAIL": "${HR_INTERVIEWER_EMAIL}",
        "HR_INTERVIEWER_PASSWORD": "${HR_INTERVIEWER_PASSWORD}",
        "HR_CANDIDATE_NAME": "${HR_CANDIDATE_NAME}",
        "HR_CANDIDATE_EMAIL": "${HR_CANDIDATE_EMAIL}"
      }
    }
  }
}
```

Then `export` the five variables in your shell and start `claude` from it. `claude mcp add -e NAME=value` also works, but it saves the value in Claude Code's configuration file.

**Codex.** In `~/.codex/config.toml`, `env_vars` forwards variables from the environment Codex runs in, without writing their values:

```toml
[mcp_servers.a11y-auditor]
command = "npx"
args = ["--yes", "github:sumanthtps/deque-a11y-auditor", "mcp"]
env_vars = ["BASE_URL", "HR_INTERVIEWER_EMAIL", "HR_INTERVIEWER_PASSWORD", "HR_CANDIDATE_NAME", "HR_CANDIDATE_EMAIL"]
tool_timeout_sec = 900
```

**Other assistants.** Put the variables in the entry's `env`. The values are then saved in that assistant's settings file, so use a test account.

Then ask, for example: "Check sign_in_status, then audit /your/interviewer/page as the interviewer, with landing_ready [data-test-id=interviewer-home]." The automatic sign-in cannot answer a two-step code, single sign-on, or a CAPTCHA; for those accounts, use the command line and a session saved by hand. The `.mcp.json` and `env_vars` forms were checked against the Claude Code MCP guide (code.claude.com/docs/en/mcp) and the Codex MCP guide on December 21, 2026; CI tests the sign-in through the MCP server itself, not through these assistants.

### Add it to an assistant

Claude Code:

```bash
claude mcp add a11y-auditor -- npx --yes github:sumanthtps/deque-a11y-auditor mcp
```

Claude Desktop, Cursor, and most other assistants take a JSON entry like this one:

```json
{
  "mcpServers": {
    "a11y-auditor": {
      "command": "npx",
      "args": ["--yes", "github:sumanthtps/deque-a11y-auditor", "mcp"]
    }
  }
}
```

Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.a11y-auditor]
command = "npx"
args = ["--yes", "github:sumanthtps/deque-a11y-auditor", "mcp"]
```

Installing from GitHub on every start is slow. With a clone, after `npm ci`, point the assistant at `node` and the full path of `dist/cli.js` with the argument `mcp` instead. Desktop apps often start servers from the root folder, so add `"env": { "A11Y_MCP_WORKSPACE": "/path/to/your/project" }` to the entry when you want `run_test_case` to read your case files.

### Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `A11Y_MCP_WORKSPACE` | the folder the server starts in | The project folder that case files are read from. A server started from the root or home folder, as some desktop apps do, gets none unless you set this, and then reads no case files |
| `A11Y_MCP_RESULTS` | `results/mcp` in the project folder, or the system temp folder when there is none | Where each run's reports are saved, one folder per run |
| `A11Y_MCP_TIMEOUT_MS` | `900000` (15 minutes) | Longest a single run may take |
| `A11Y_MCP_ALLOW_LOCAL` | off | Set to `1` to audit localhost and private network addresses |

The AI settings in the [accuracy and AI guide](11-accuracy-and-ai.md) apply too.

### Safety

- Runs happen one at a time, so two screen readers never talk over each other.
- Only `http` and `https` pages are audited. Local and private addresses, including their disguised forms such as `[::ffff:127.0.0.1]` and cloud metadata names ending in `.internal`, are refused unless `A11Y_MCP_ALLOW_LOCAL=1`, because an assistant can be steered by what it reads on a page. A public name that points to a private address is not caught, so keep the server off machines that can reach sensitive internal sites, or leave `A11Y_MCP_ALLOW_LOCAL` off and audit only public pages.
- `list_findings`, `run_test_case`, and `compare_runs` only read files inside the results folder or the project folder, after following links.
- Sign-in credentials come only from the server's environment variables. No tool takes one, no answer contains one, and signed-in reports keep restricted evidence unless `masked_evidence` is set.
- A run that goes past `A11Y_MCP_TIMEOUT_MS`, or that the assistant cancels, is stopped with everything it started; on Windows that uses `taskkill`. Assistants that ask for progress get an update every 20 seconds.
- A VoiceOver or NVDA run takes over the computer's speech and keyboard while it runs. Set the reader up once first: on Windows, `npx --package @guidepup/setup guidepup setup` and `npx --package @guidepup/setup guidepup install nvda` (the `--package` part lets these run outside a clone of this repository); on macOS, the VoiceOver Utility setting and the permission prompt in [step 1](01-setup.md#macos-voiceover). The Action does this for you on GitHub's runners.

## GitHub Action

Add a workflow to any repository:

```yaml
name: Accessibility
on: [pull_request]
jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: sumanthtps/deque-a11y-auditor@main
        with:
          command: discover
          url: https://staging.example.com
```

With the screen readers, run one job per system:

```yaml
jobs:
  screen-readers:
    strategy:
      fail-fast: false
      matrix:
        os: [macos-15, windows-2025]
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@v4
      - uses: sumanthtps/deque-a11y-auditor@main
        with:
          command: audit
          case: cases/checkout.json
          reader: native
          artifact-name: a11y-${{ matrix.os }}
```

### Inputs

| Input | Default | Meaning |
| --- | --- | --- |
| `command` | `discover` | `discover`, `audit`, `suite`, `auto`, `reading-order`, or `selftest` |
| `url` | | The page; needed for `discover`, `auto`, and `reading-order` |
| `case` | | A case file, for `audit` |
| `config` | | A suite file, for `suite` |
| `reader` | `browser-only` | `browser-only`, `virtual`, or `native` (VoiceOver on macOS, NVDA on Windows) |
| `output` | `a11y-results` | Folder for the reports |
| `video` | `all` | `all`, `failures`, or `off` |
| `args` | | More options for the command, separated by spaces |
| `fail-on-findings` | `true` | `false` reports failures without failing the step |
| `upload` | `true` | Upload the reports as an artifact |
| `artifact-name` | `a11y-report` | Give each matrix job its own name |
| `node-version` | `24` | Node.js version |

### Outputs

| Output | Meaning |
| --- | --- |
| `result` | `pass`, `fail` (findings), or `error` (could not finish) |
| `exit-code` | 0, 1, or 2 |
| `report` | Path of the HTML report |

A run that cannot finish always fails the step, whatever `fail-on-findings` says.

To pin a version, the repository owner can tag a release, for example `v1`, and workflows can then use `@v1` instead of `@main`.

## How these are tested

The `CLI, MCP server and Action` workflow runs on Linux, macOS, and Windows on every pull request:

- The command line tool, including a package installed the way `npx` installs it.
- The MCP server over standard input and output, as an assistant uses it: it audits a page with a planted bug, reads the findings and the suggested fix, runs a test case that must pass and one that must fail, compares those two runs both ways, and signs in as the interviewer and the candidate on the practice pages, then checks that no credential is in any answer or saved file.
- The MCP server and the Action with VoiceOver on macOS and NVDA on Windows.
- The Action itself, with `uses: ./`: the self-test, a page scan that must find the planted bug, and a test case that must pass.
