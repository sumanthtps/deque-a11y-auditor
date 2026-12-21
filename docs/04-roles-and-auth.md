# 4. Use separate role sessions

The auditor audits signed-in pages from a saved session: a file with the browser's cookies and storage after someone signed in. There are two ways to make one, and a journey can use two roles at once.

Use a dedicated test account for each role, with disposable data. Keep credentials in your shell, a git-ignored `.env` file, or Actions secrets, never in a file you commit. Every command reads `.env` from the folder you run it in by itself (`.env.example` lists the settings), and a value set in your shell wins over the file. Session files go in `.auth/`, which Git ignores.

## The site address: BASE_URL

Set `BASE_URL` to the site, for example `https://www.hackerrank.com`. Every `--url` option, every `url` in a suite file, and every role address in a journey can then be a path:

- a path that starts with `/` is taken from the site's root: with `BASE_URL=https://staging.example.com/app`, `/work/login` is `https://staging.example.com/work/login`;
- any other path is taken from `BASE_URL` itself: `dashboard` is `https://staging.example.com/app/dashboard`;
- a full `https://` address is used as it is.

With `BASE_URL` set, `discover`, `auto`, and `reading-order` scan `BASE_URL` itself when `--url` is left out.

## Sign in automatically: interviewer and candidate

For HackerRank's two roles, the auditor can sign in from environment variables.

| Variable | For | What it is |
| --- | --- | --- |
| `HR_INTERVIEWER_EMAIL` | interviewer | The test interviewer's email |
| `HR_INTERVIEWER_PASSWORD` | interviewer | Its password |
| `HR_CANDIDATE_NAME` | candidate | The name to enter |
| `HR_CANDIDATE_EMAIL` | candidate | The email to enter |
| `CANDIDATE_URL` | candidate | The interview link. In a journey with roles it replaces the link taken from the interviewer's page |

**Interviewer.** The auditor opens the sign-in page, fills `#input-email`, presses the submit button (Next), fills `#input-password`, and presses the submit button again. Once the password field has gone, it saves the session to `.auth/interviewer.json`. Before the next run it opens the sign-in page with that session; if no email or password field shows there, the session still works and the password is not typed again.

**Candidate.** On the interview link's page, the auditor fills the name field and the email field and presses the submit button. Nothing more. The fields are found by their type, `name`, `id`, or label, because the page has no fixed ids.

```sh
npm run sign-in -- --role interviewer
npm run sign-in -- --role candidate --url https://www.hackerrank.com/your-interview-link
```

Add `--headed` to watch it, and `--output` to save the session somewhere else. Then use the saved session as in the next section, or let a command sign in by itself with `--sign-in`:

```sh
npm run discover -- --url /your/interviewer/page --role interviewer --sign-in --landing-ready '[data-test-id=interviewer-home]' --report results/interviewer.json
npm run audit -- --url /your/interviewer/page --case cases/interviewer-filters.json --role interviewer --sign-in --ready '#refresh'
```

Replace the page paths and selectors with ones from your site. `--sign-in` works on `audit`, `discover`, `auto`, and `reading-order`, with `--role interviewer` or `--role candidate`. For a candidate, `--url` is the interview link. In a suite file, `"signIn": true` on a case does the same for that case's `role`.

If the real pages differ, these optional variables change where the auditor looks. Each takes a CSS selector, except `HR_LOGIN_URL` and `HR_INTERVIEWER_SESSION`.

| Variable | Default |
| --- | --- |
| `HR_LOGIN_URL` | `/work/login`, a path from `BASE_URL` or a full address |
| `HR_EMAIL_SELECTOR` | `#input-email` |
| `HR_PASSWORD_SELECTOR` | `#input-password` |
| `HR_SUBMIT_SELECTOR` | `button[type=submit]` |
| `HR_INTERVIEWER_READY` | none: signed in once the password field has gone. Set it to something that only shows when signed in, and both the sign-in and the session check wait for that instead |
| `HR_INTERVIEWER_SESSION` | `.auth/interviewer.json` |
| `HR_CANDIDATE_NAME_SELECTOR`, `HR_CANDIDATE_EMAIL_SELECTOR`, `HR_CANDIDATE_SUBMIT_SELECTOR` | the first visible field or button that fits |
| `HR_CANDIDATE_READY` | none: entered once the email field has gone |

The sign-in runs in a browser window of its own that is never recorded. Errors name the variable that is missing, never a value. Signed-in runs keep restricted evidence by default: no screenshots, page text, focus map, or video. Do not turn on Playwright's debug logging (`DEBUG=pw:api`) in a run with real credentials, because it prints what is typed.

The automatic sign-in cannot answer a two-step code, a single sign-on page, or a CAPTCHA. For those, sign in by hand.

### From an AI assistant

The MCP server signs in the same way, from the same variables in the environment the assistant starts it with. `audit_page`, `run_test_case`, and `reading_order` take `role` (`interviewer` or `candidate`); `audit_page` and `reading_order` also need `landing_ready`, the selector that exists only when signed in. A case file with a `roles` list signs its roles in by itself. No tool takes a credential, and `sign_in_status` shows which variables are set without showing their values. How to pass the variables to Claude Code, Codex, and other assistants is in the [command line, MCP, and Action guide](12-cli-mcp-action.md#signed-in-pages-from-an-assistant).

## Sign in by hand

Capture saved Playwright state once in a visible desktop session.

```sh
npm run auth -- --url https://staging.example.com/login --output .auth/interviewer.json --ready '[data-test-id=interviewer-home]'
npm run auth -- --url https://staging.example.com/login --output .auth/candidate.json --ready '[data-test-id=candidate-home]'
```

Complete sign-in in Chromium, return to the shell, and press Enter. Use separate rooms or disposable data where possible. Saved state can contain session cookies or application storage, so keep it in the ignored `.auth/` directory and provision it separately on CI runners.

Use the paths in a suite configuration. They are relative to the configuration file.

```json
{
  "name": "Interviews accessibility checks",
  "cases": [
    {
      "id": "interviewer-filters",
      "role": "interviewer",
      "url": "https://staging.example.com/interviewer",
      "ready": "[data-test-id=interviewer-home]",
      "plan": "interviewer-filters.json",
      "storageState": "../.auth/interviewer.json"
    }
  ]
}
```

Add an independent candidate entry with its own storage state, page, and plan. If a session expires or the role-specific page does not load, the readiness check records a runner error instead of reporting results for a sign-in page.

## One journey, two roles

A journey can switch between roles, for example an interviewer who starts an interview and a candidate who joins it. List the roles in the case file, and name the role on every step:

```json
{
  "name": "Interviewer starts the interview, candidate joins",
  "roles": {
    "interviewer": { "url": "dashboard.html", "signIn": "interviewer", "ready": "#start-interview" },
    "candidate": { "url": "{interviewLink}", "signIn": "candidate", "ready": "#raise-hand" }
  },
  "steps": [
    { "role": "interviewer", "key": "Tab", "focus": "#start-interview" },
    { "role": "interviewer", "capture": { "name": "interviewLink", "selector": "#candidate-link", "attribute": "href" } },
    { "role": "candidate", "key": "Tab", "focus": "#raise-hand" }
  ]
}
```

- Each role gets its own browser window and session. `signIn` signs that role in as above before its first step; leave it out for a page that needs no sign-in.
- A role's `url` is a path from `BASE_URL`, a full address, or `{name}` of a value captured earlier. A `capture` step reads `href` or `src` (as a full address), `value`, `text` (the default), or any other attribute of one element. A capture must come before the first step of the role that uses it.
- Before each step, the auditor brings that role's window to the front, because VoiceOver and NVDA only read the window in front. Each role keeps where its own focus was, so a later interviewer step carries on from the interviewer's last step.
- Leave out `--url` and `--sign-in`: the roles list gives both. The report marks each step and check with its role.

[cases/practice-two-roles.json](../cases/practice-two-roles.json) is a full example. It runs on practice pages in `fixtures/hackerrank-practice` that use the same field ids and steps as the real sign-in. To run it yourself, serve the fixtures in one terminal and run it in another, with made-up credentials:

```sh
node test/serve-fixtures.mjs 8731
BASE_URL=http://127.0.0.1:8731/hackerrank-practice HR_LOGIN_URL=login.html HR_INTERVIEWER_SESSION=.auth/practice-interviewer.json HR_INTERVIEWER_EMAIL=test@example.com HR_INTERVIEWER_PASSWORD=practice HR_CANDIDATE_NAME=Test HR_CANDIDATE_EMAIL=candidate@example.com npm run audit -- --case cases/practice-two-roles.json --browser-only
```

`node test/verify-roles.mjs` runs the same journey in CI with fake credentials, browser only, with the virtual reader, and with VoiceOver and NVDA, and checks that no credential reaches a report or a session file.

Limits: journey steps press keys and never type, so anything a role must type beyond its sign-in has to happen before the journey. The real HackerRank pages have not been run with these settings, because that needs a real test account: check the defaults above on the first run.
