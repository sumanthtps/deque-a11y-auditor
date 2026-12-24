import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { electronSetting, frontAppPattern, isElectron } from "../src/electron.ts";

test("no Electron setting means a web run", () => {
  assert.equal(electronSetting(undefined, {}), null);
});

test("an app folder runs with the electron binary", () => {
  const setting = electronSetting("fixtures/electron-practice", {})!;
  assert.match(setting.app!, /fixtures[\\/]electron-practice$/);
  assert.match(setting.executable, /electron/i);
  assert.deepEqual(setting.args, []);
});

test("A11Y_ELECTRON_APP and A11Y_ELECTRON_ARGS come from .env", () => {
  const setting = electronSetting(undefined, { A11Y_ELECTRON_APP: "fixtures/electron-practice", A11Y_ELECTRON_ARGS: " --lang=en  --no-sandbox " })!;
  assert.deepEqual(setting.args, ["--lang=en", "--no-sandbox"]);
});

test("a packaged app runs its own executable", async () => {
  const folder = await mkdtemp(join(tmpdir(), "electron-setting-"));
  try {
    const executable = join(folder, "Practice.app", "Contents", "MacOS", "Practice");
    await mkdir(join(folder, "Practice.app", "Contents", "MacOS"), { recursive: true });
    await writeFile(executable, "");
    const setting = electronSetting(undefined, { A11Y_ELECTRON_EXECUTABLE: executable })!;
    assert.equal(setting.app, null);
    assert.equal(setting.executable, executable);
    // VoiceOver names the packaged app by its .app name, so the reader may stay on it.
    assert.ok(frontAppPattern(setting).test("Practice"));
    assert.ok(!frontAppPattern(setting).test("Mail"));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("missing paths are explained", () => {
  assert.throws(() => electronSetting("no/such/app", {}), /does not exist\. Give the app's folder/);
  assert.throws(() => electronSetting(undefined, { A11Y_ELECTRON_EXECUTABLE: "no/such/binary" }), /A11Y_ELECTRON_EXECUTABLE names .* which does not exist/);
});

test("the reader stays on the browser for a web run and on Electron for an app", () => {
  assert.ok(frontAppPattern(null).test("Google Chrome for Testing"));
  assert.ok(!frontAppPattern(null).test("Electron"));
  const setting = electronSetting("fixtures/electron-practice", {})!;
  assert.ok(frontAppPattern(setting).test("Electron"));
  assert.ok(!frontAppPattern(setting).test("Finder"));
  assert.equal(isElectron({ electron: true }), true);
  assert.equal(isElectron({}), false);
});
