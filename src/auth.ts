import "./env.ts";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { messageOf, supportedUrl, writeJson } from "./files.ts";

let browser;
let input;
try {
  const { values } = parseArgs({ options: {
    url: { type: "string" },
    output: { type: "string" },
    ready: { type: "string" },
  } });
  if (!values.url || !values.output || !process.stdin.isTTY) {
    throw new Error("From an interactive terminal, pass --url and --output (prefer .auth/role.json).");
  }
  const url = supportedUrl(values.url);
  browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(url.href);
  input = createInterface({ input: process.stdin, output: process.stdout });
  await input.question("Sign in with the test account in Chromium, then press Enter here. ");
  if (values.ready) await page.locator(values.ready).waitFor({ state: "visible" });
  const path = await writeJson(values.output, await context.storageState({ indexedDB: true }), 0o600);
  console.log(`Saved browser session to ${path}`);
} catch (error) {
  console.error(messageOf(error));
  process.exitCode = 2;
} finally {
  input?.close();
  await browser?.close();
}
