# Audit an Electron desktop app

An Electron app's windows are Chromium pages, so the auditor runs its usual checks on the app's first window: the axe-core scan, the keyboard and focus checks, pressing controls and what they open, and, on a Mac or Windows machine, VoiceOver or NVDA reading the window and listening at its Tab stops. Native Mac and Windows apps that are not built with Electron are not supported yet.

Playwright drives the app through its [Electron support](https://playwright.dev/docs/api/class-electron), which Playwright calls experimental and runs on Electron 32 and later.

## Run it

Give the app's folder, the one with its `package.json`, after installing the app's own packages there:

```sh
npm run auto -- --electron ../your-app                    # scan, keyboard checks, presses, and the screen reader on Mac or Windows
npm run auto -- --electron ../your-app --no-screen-reader # the same without VoiceOver or NVDA
npm run reading-order -- --electron ../your-app           # only the screen reader pass: reading order, Tab stops
```

The auditor uses the `electron` package that the app depends on. For a packaged app, point at its executable instead, in `.env` or the shell:

```sh
A11Y_ELECTRON_EXECUTABLE=/Applications/YourApp.app/Contents/MacOS/YourApp npm run auto
```

Settings, which `.env` can hold like every other setting:

- `A11Y_ELECTRON_APP`: the app's folder or main script, the same as `--electron`.
- `A11Y_ELECTRON_EXECUTABLE`: a packaged app's executable, run in place of the electron binary.
- `A11Y_ELECTRON_ARGS`: more command line arguments for the app, separated by spaces.

The report is in `results/auto/index.html`, titled with the window's title, and its notes say that an app was tested and which parts were not.

## How it runs

- **One window.** The app's first window is the page tested. Nothing is crawled, because an app has no links to follow.
- **A fresh copy each pass.** Each pass (the scan, the presses, the screen reader) starts the app again with an empty profile in a temporary folder, passed as `--user-data-dir`, so the app's saved settings and sign-ins are not used and nothing from the test run stays behind in that profile. An app that writes files elsewhere, or calls a server, still does that, so use a test build or a test account.
- **Signed out.** `--role`, `--sign-in` and `--storage-state` are refused with `--electron`.
- **Tab goes round.** In an app window, Tab goes from the last control back to the first, as there is no address bar to leave to. The keyboard check knows this, so a window with one control is not reported as a keyboard trap.
- **The screen reader stays on the app.** VoiceOver's read-through stops if another app comes to the front. It accepts the app named "Electron" (an app run from its folder) or the packaged app's name.

## Limits

- Other windows, native menus, the menu bar, dialogs that the operating system draws (open and save), and the system tray are untested.
- A packaged app built with the `EnableNodeCliInspectArguments` [fuse](https://electronjs.org/docs/latest/tutorial/fuses) turned off may refuse to start under automation; the error says so. Use a test build with that fuse on.
- Saved accessibility tree baselines (`--aria-baselines`) are kept per browser. Electron's Chromium can expose a page a little differently from Playwright's Chromium, so the self-test skips them inside Electron.
- On Linux, Electron needs a display (`xvfb-run -a npm run auto -- --electron ...`), and Ubuntu's AppArmor can refuse Electron's sandbox for unprivileged users; CI sets `A11Y_ELECTRON_ARGS=--no-sandbox` for the practice app only.

## How it is tested

- `fixtures/electron-practice` is a small Electron app with five planted bugs: an icon button with no name, a switch that does not say whether it is on, a picture with no text, a field labelled only by its placeholder, and a heading level that skips. `node test/verify-electron.ts` must find all five, and with `--native` on macOS or Windows, VoiceOver or NVDA must read the window and speak at its Tab stops.
- `npm run selftest -- --electron fixtures/electron-practice` opens every practice page in `fixtures/practice` inside the app's window and grades it as the browser self-test does. It caught 30 of 30 planted bugs, suggested the right fix for 13 of 13, and raised no false alarm on the clean pages on Linux, macOS 15 and Windows 2025 in CI (Dec 24, 2026, Electron 45.8.2). The practice app's five bugs were all found with VoiceOver on macOS and with NVDA on Windows as well.
