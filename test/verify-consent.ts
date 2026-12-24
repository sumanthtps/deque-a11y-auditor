import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { acceptCookies, grantPermissions, mediaArguments, passCookieNotice } from "../src/consent.ts";
import { portOf } from "./helpers.ts";

const banner = (text: string, button = "Accept all", extra = "") => `<div id="note" ${extra}><p>${text}</p><button onclick="document.cookie='choice=yes';this.closest('#note').remove()">${button}</button><button>Reject</button></div>`;
const pages: Record<string, string> = {
  "/banner": banner("We use cookies to improve this site."),
  "/late": `<script>setTimeout(() => document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(banner("This site uses cookies.", "OK"))}), 900)</script>`,
  "/frame": '<iframe src="/banner" title="Notice"></iframe>',
  "/terms": banner("You must agree to the terms of service before the interview.", "I agree"),
  "/health": banner("We use cookies to make this site work.", "I'm OK with analytics cookies"),
  "/analytics": banner("We also use cookies for analytics.", "Accept analytics cookies"),
  "/slow": `<div id="note"><p>We use cookies.</p><button>Ok</button></div><script>setTimeout(() => document.querySelector("button").addEventListener("click", () => document.querySelector("#note").remove()), 1500)</script>`,
  "/stuck": "<div><p>We use cookies.</p><button>Ok</button></div>",
  "/remembers": `<input id="email" autofocus aria-label="Email"><script>if (!document.cookie.includes("choice")) document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(banner("We use cookies."))})</script>`,
  "/forgets": `<input id="email" autofocus aria-label="Email">${banner("We use cookies.").replace("document.cookie='choice=yes';", "")}`,
  "/plain": "<button>Accept</button><p>Accept the candidate.</p>",
  "/camera": "<video></video>",
};
const server = createServer((request, response) => response.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><html lang="en"><title>Consent</title><body>${pages[request.url ?? ""] ?? ""}</body></html>`));
await once(server.listen(0, "127.0.0.1"), "listening");
const base = `http://127.0.0.1:${portOf(server)}`;
const browser = await chromium.launch({ args: mediaArguments("chromium") });
try {
  const visit = async (path: string) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(base + path);
    const result = await acceptCookies(page, { limit: 2500 });
    const buttons = (await Promise.all(page.frames().map((frame) => frame.getByRole("button").count()))).reduce((a, b) => a + b);
    await context.close();
    return { result, buttons };
  };
  const [plainBanner, late, frame, terms, plain, health, analytics, slow, stuck] = await Promise.all(["/banner", "/late", "/frame", "/terms", "/plain", "/health", "/analytics", "/slow", "/stuck"].map(visit));
  assert.deepEqual(plainBanner, { result: { name: "Accept all", closed: true }, buttons: 0 });
  assert.deepEqual(late, { result: { name: "OK", closed: true }, buttons: 0 });
  assert.deepEqual(frame, { result: { name: "Accept all", closed: true }, buttons: 0 });
  assert.equal(health.buttons, 0);
  assert.equal(analytics.buttons, 0);
  assert.deepEqual(slow, { result: { name: "Ok", closed: true }, buttons: 0 }, "A button that responds late is pressed again");
  assert.deepEqual(stuck, { result: { name: "Ok", closed: false }, buttons: 1 }, "A notice that never closes is reported as open");
  assert.deepEqual(terms, { result: null, buttons: 2 }, "Terms are never accepted as if they were cookies");
  assert.deepEqual(plain, { result: null, buttons: 1 }, "An unrelated Accept button is never pressed");

  for (const path of ["/remembers", "/forgets"]) {
    const visitor = await browser.newContext();
    const opened = await visitor.newPage();
    await opened.goto(base + path);
    assert.deepEqual(await passCookieNotice(opened), { name: "Accept all", closed: true });
    assert.equal(await opened.evaluate(() => document.activeElement?.id), "email", `${path} must keep the page's own focus`);
    assert.equal(await opened.getByRole("button").count(), 0);
    await visitor.close();
  }

  const context = await browser.newContext();
  const granted = await grantPermissions(context, base);
  assert.deepEqual(granted, ["camera", "microphone", "geolocation", "notifications"]);
  const page = await context.newPage();
  await page.goto(`${base}/camera`);
  const labels = await page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    const names = stream.getTracks().map(({ label }) => label);
    stream.getTracks().forEach((track) => track.stop());
    return names;
  });
  assert.equal(labels.length, 2);
  assert.ok(labels.every((label) => /fake/i.test(label)), `Only fake devices may be used, got ${labels}`);
  console.log("Verified cookie acceptance and fake camera and microphone access.");
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
