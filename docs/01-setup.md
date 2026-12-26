# 1. Install and configure

Use Node.js 24.2 or later. Run commands from the repository root.

```sh
npm ci
npx playwright install chromium
npm test
```

For a single headless smoke test, use `npm run verify:browser`. On Linux CI, install Chromium with `npx playwright install --with-deps chromium`.

With an older Node, `npm ci` stops with "Unsupported engine" and names the version it needs. Recent npm versions may also warn that `ffmpeg-static` has an install script that was not run. That package is optional: only Guidepup's screen recording of its own setup uses it, so the warning can be left alone.

`npm run doctor` checks Node, the browsers, the screen reader setup and `.env` at any time, without running an audit.

## macOS VoiceOver

These steps are for macOS Ventura (13) and later, where the settings app is called System Settings.

1. Open **VoiceOver Utility**: press Command-Space, type `VoiceOver Utility`, and press Return. It is also in Applications > Utilities. With VoiceOver on, VO-Fn-F8 opens it too.
2. In the **General** category, turn on **Allow VoiceOver to be controlled with AppleScript**.
3. Turn VoiceOver on once with Command-F5, close its welcome window if one shows, and turn it off again with Command-F5, so the window does not appear during an audit.
4. Run `npm run audit`. The first time, macOS asks whether the app you started it from (for example "Terminal", "iTerm" or "Visual Studio Code") may control "VoiceOver". Click **Allow** (**OK** on older macOS).
5. If you clicked **Don't Allow**, or the run says "VoiceOver speech is unavailable", open **System Settings > Privacy & Security > Automation**. Find your terminal or editor, and turn on **VoiceOver** under it. An app is listed there only after it has asked once, so run the audit first.

Use a visible, unlocked desktop session with English VoiceOver. VoiceOver talks while the audit runs.

VoiceOver audits run in Playwright's WebKit, so install it too with `npx playwright install webkit`. WebKit shares Safari's engine, and VoiceOver says the same in both. On the W3C ARIA-AT results, VoiceOver agreed with people on 98.9% of checks in WebKit and in Safari, and 96.8% in Chromium. In WebKit, links are reached with Option+Tab, as in Safari with "Press Tab to highlight each item" off, so the auditor sends Option+Tab for every Tab. To audit in Chromium instead, pass `--browser chromium`. The `--mac-driver guidepup` driver keeps Chromium.

The first time, macOS may also ask whether your terminal may control "System Events", which brings the WebKit window to the front. Click **Allow**. If it is refused, the run goes on and prints a warning; the speech probe then fails if VoiceOver cannot hear the window.

### When macOS needs Accessibility permission

The default driver does not need it: it reads VoiceOver's speech through AppleScript, and Playwright sends the keys to the browser. Two things do need it, because they press keys as a person would:

- **Safari runs** of the accuracy check (`npm run aria-at -- --aria-at ../aria-at --browser safari`, see [step 9](11-accuracy-and-ai.md)), which send keys through System Events. macOS also asks to let your terminal control "Safari" and "System Events"; click **Allow** for both.
- **The Guidepup driver** (`--mac-driver guidepup`).

To give it:

1. Open **System Settings > Privacy & Security > Accessibility**.
2. Your terminal or editor is not in the list until you add it. Click the **+** button below the list, choose the app (Terminal is in Applications > Utilities), and click **Open**. macOS may ask for your password or Touch ID.
3. Make sure the switch next to the app is on, then quit and reopen that app.

`npx guidepup setup` can make these changes for you only where it may edit macOS's privacy database, which needs System Integrity Protection turned off, as on CI runners. On your own Mac, use the steps above instead. [Guidepup's manual setup](https://www.guidepup.dev/docs/guides/manual-voiceover-setup) and [Apple's guide to Accessibility permission](https://support.apple.com/guide/mac-help/mh43185/mac) have the same steps.

```sh
npm run audit
npm run verify:native
```

The default macOS driver starts VoiceOver when needed and reads its actual announcements through AppleScript. It leaves an already-running VoiceOver session active. A separate Guidepup profile driver is available. To use it, configure Guidepup, install its VoiceOver asset, and add `--mac-driver guidepup` to the audit or suite command.

## Windows NVDA

Use a visible Windows desktop session for the runner. Keep the session available while the tests execute.

```sh
npx guidepup setup
npx guidepup install nvda
npm run audit
npm run verify:native
```

Guidepup installs and drives the designated NVDA version. See [Guidepup setup](https://www.guidepup.dev/docs/guides/machine-setup) and [manual VoiceOver permissions](https://www.guidepup.dev/docs/guides/manual-voiceover-setup).
