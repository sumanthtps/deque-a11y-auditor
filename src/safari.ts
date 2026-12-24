// Drives Safari on macOS through AppleScript, for runs that must match what people heard with
// VoiceOver and Safari. Playwright's WebKit is not Safari, and safaridriver stops its session as soon
// as a real key is pressed, so pages open by AppleScript and keys go through System Events, as a
// person would press them.
import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const osascript = async (script: string, timeout = 15000) => (await exec("/usr/bin/osascript", ["-e", script], { timeout })).stdout.trim();
// AppleScript string literals accept the same escapes as JSON for quotes and backslashes.
const literal = (value: unknown) => JSON.stringify(String(value).replace(/[\r\n]+/g, " "));

// Lets AppleScript run JavaScript in Safari. "Press Tab to highlight each item" is turned off, so plain
// Tab reaches only form controls and Option+Tab reaches every item, links included. In December 2026 the
// accuracy runs where plain Tab reached links (the setting on) scored 95.0% on ARIA-AT every time, and
// the runs that used Option+Tab scored 98.9% every time: with the setting on, Tab skipped links inside
// open menus and left radio groups by the wrong item. Safari must be closed while its settings change.
export async function prepareSafari() {
  await osascript('tell application "Safari" to quit').catch(() => {});
  await delay(1500);
  const settings = [
    ["AllowJavaScriptFromAppleEvents", "true"], ["IncludeDevelopMenu", "true"], ["WebKitTabToLinksPreferenceKey", "false"],
    ["com.apple.Safari.ContentPageGroupIdentifier.WebKit2TabsToLinks", "false"], ["AutoOpenSafeDownloads", "false"],
  ];
  for (const [key, value] of settings) {
    await exec("/usr/bin/defaults", ["write", "com.apple.Safari", key, "-bool", value], { timeout: 5000 });
  }
}

const keyCodes: Record<string, number> = { Tab: 48, Space: 49, Enter: 36, Escape: 53, ArrowLeft: 123, ArrowRight: 124, ArrowDown: 125, ArrowUp: 126 };

export type SafariBrowser = ReturnType<typeof safariBrowser>;

export function safariBrowser() {
  let version = "";
  // Safari moves to links with Option+Tab while "Press Tab to highlight each item" is off, and with
  // plain Tab while it is on. A probe decides which keys stand for Tab.
  let tabModifier: string | null = null;
  const run = (code: string) => osascript(`tell application "Safari" to do JavaScript ${literal(code)} in front document`);
  return {
    name: "safari",
    get version() {
      return version;
    },
    async start() {
      version = await osascript('version of application "Safari"');
      // Safari can refuse Apple events for a moment right after its settings change, so try a few times.
      for (let attempt = 1; ; attempt++) {
        try {
          await osascript('tell application "Safari"\nactivate\nif (count of documents) = 0 then make new document\nend tell', 30000);
          break;
        } catch (error) {
          if (attempt >= 4) throw error;
          await delay(3000 * attempt);
        }
      }
      try {
        await run("1 + 1");
      } catch (error) {
        throw new Error("Safari does not allow JavaScript from AppleScript. Run prepareSafari, or turn on Develop > Allow JavaScript from Apple Events.", { cause: error });
      }
    },
    async open(url: string | URL) {
      await osascript(`tell application "Safari"\nactivate\nset URL of front document to ${literal(url)}\nend tell`);
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const state = await run("location.href + ' ' + document.readyState").catch(() => "");
        if (state === `${url} complete`) return;
        await delay(200);
      }
      throw new Error(`Safari did not finish loading ${url}.`);
    },
    evaluate: (code: string) => run(code),
    async front() {
      await osascript('tell application "Safari" to activate');
    },
    set tabModifier(value: string | null) {
      tabModifier = value;
    },
    get tabModifier(): string | null {
      return tabModifier;
    },
    // A real key press through System Events, which VoiceOver hears like a person's.
    async press(key: string, { raw = false } = {}) {
      const parts = key.split("+");
      const name = parts.pop() ?? "";
      if (!Object.hasOwn(keyCodes, name)) throw new Error(`Safari runs do not support the key ${key}.`);
      const modifiers = new Set(parts);
      if (name === "Tab" && tabModifier && !raw) modifiers.add(tabModifier);
      const names: Record<string, string> = { Shift: "shift", Alt: "option", Control: "control", Meta: "command" };
      const using = modifiers.size ? ` using {${[...modifiers].map((item) => `${names[item]} down`).join(", ")}}` : "";
      await osascript(`tell application "System Events" to key code ${keyCodes[name]}${using}`);
    },
    // Closes every window and opens the address in a new one, whose page gets keyboard focus.
    async reopen(url: string | URL) {
      await osascript(`tell application "Safari"\nactivate\nclose every window\nmake new document with properties {URL:${literal(url)}}\nend tell`);
      await delay(500);
      await this.open(url);
      await osascript('tell application "Safari" to activate');
      await delay(300);
    },
    async close() {
      await osascript('tell application "Safari" to quit').catch(() => {});
    },
  };
}
