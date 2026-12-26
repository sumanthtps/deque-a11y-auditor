import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import XlsxPopulate from "xlsx-populate";
import { readJson, writeJson } from "../src/files.ts";
import { speechLedger, speechRules } from "../src/speech-rules.ts";
import { scanSpeech, startStatusRecording, watchStatusMessages } from "../src/speech-scan.ts";
import { asCheck, portOf } from "./helpers.ts";
import type { Run } from "../src/types.ts";

// Faulty and corrected markup, one pair per pattern.
const long = "Esta página está pensada para los candidatos que van a hacer una entrevista con una empresa";
const patterns = {
  "sr-abbreviation": ["<p><abbr>GDS</abbr> is here.</p>", "<p><abbr title='Government Digital Service'>GDS</abbr> is here. Digital Service (<abbr>DS</abbr>) too.</p>"],
  "sr-visual-list": ["<div>* apple<br>* orange<br>* pear</div>", "<p>12 High Street<br>Leeds<br>UK</p><p>A - B<br>C - D<br>E - F</p>"],
  "sr-table-headers": ["<table><thead><tr><td>Name</td><td>Age</td></tr></thead><tr><td>Beth</td><td>8</td></tr></table>", "<table><thead><tr><th>Name</th><th>Age</th></tr></thead><tr><td>Beth</td><td>8</td></tr></table>"],
  "sr-css-image": ["<div style='background:url(/img/warning.png)'>Your time is nearly over.</div>", "<div style='background:url(/img/warning.png)'>Warning: your time is nearly over.</div><div style='background:url(/img/forewarnings.png)'>Hello there</div>"],
  "sr-css-text": ["<style>.x::after{content:'Pizza'}</style><p class='x'>I like </p>", "<style>.x::after{content:'\\201D'}.y::before{content:'new' / ''}</style><p class='x'>I like</p><p class='y'>Tea</p>"],
  "sr-link-purpose": ["<p>To know more, visit my <a href='/me'>page</a>.</p>", "<p>Visit <a href='/me'>my profile page</a> or <a href='/info'>Info</a>.</p>"],
  "sr-nested-title": ["<a href='/vote'><div title='upvote' style='width:20px;height:20px'></div></a>", "<a href='/vote' aria-label='upvote'><div title='upvote' style='width:20px;height:20px'></div></a>"],
  "sr-reading-order": [`<div>${["Moisturise", "Exfoliate", "Cleanse"].map((step) => `<div style="float:right;width:33%">${step}</div>`).join("")}</div>`,
    `<div style="display:flex">${["Cleanse", "Exfoliate", "Moisturise"].map((step) => `<div>${step}</div>`).join("")}</div>
     <div style="display:grid;grid-template-columns:1fr 1fr"><div><p>Story</p><p>Landing is near</p></div><div><p>Recipe</p><p>Grilled salmon</p></div></div>
     <div style="display:flex;flex-direction:row-reverse"><button>Continue</button><button>Back</button></div>
     <div dir="rtl" style="display:flex"><p>One</p><p>Two</p></div>`],
  "sr-vague-name": ["<button>Click</button>", "<button>Submit application</button>"],
  "sr-group-unnamed": ["<fieldset><legend></legend><label>Day <input></label></fieldset>", "<fieldset><legend>Date</legend><label>Day <input></label></fieldset>"],
  "sr-hint-not-linked": ["<div><label for='a'>Number</label><p class='form-hint'>It is on your payslip.</p><input id='a'></div>", "<div><label for='a'>Number</label><p id='h' class='form-hint'>It is on your payslip.</p><input id='a' aria-describedby='h'></div>"],
  "sr-error-not-identified": ["<form><div role='alert'>You need to fix the errors on this page.</div><label>Surname <input></label></form>", "<form><div role='alert'>There is an error. Surname is missing.</div><label>Surname <input></label></form>"],
  "sr-language-part": [`<p>${long}.</p>`, `<p lang="es">${long}.</p><p>The word siesta and the name Los Angeles are fine in this sentence for you.</p>`],
  "sr-voice-control-name": ["<button aria-label='Open catalogue search'>Search</button>", "<button>Search the catalogue</button><button aria-label='Search'>Search</button><button aria-label='Search our shop'>Search</button>"],
  "sr-language-name": ["<button aria-label='खोजें'>🔍</button>", "<button aria-label='खोजें' lang='hi'>🔍</button>"],
  "sr-direction": ["<p lang='ar'>مرحبا بكم في متجرنا الجديد، افتح 2024!</p>", "<p lang='ar' dir='rtl'>مرحبا بكم في متجرنا الجديد، افتح 2024!</p>"],
  "sr-paste-blocked": ["<form><label>Password <input type='password' autocomplete='current-password' onpaste='return false'></label></form>", "<form><label>Password <input type='password' autocomplete='current-password'></label><label>Code <input name='otp' autocomplete='one-time-code' onpaste='event.preventDefault(); this.value = event.clipboardData.getData(\"text\")'></label><label><input type='checkbox' name='stay-login'> Keep me signed in</label></form>"],
  "sr-autocomplete-missing": ["<form><label>Username <input name='username'></label></form>", "<form><label>Username <input name='username' autocomplete='username'></label></form>"],
  "sr-cognitive-test": ["<form><label>What is 3 + 4? <input name='sum'></label><p><a href='/help'>Help</a></p></form>", "<form><label>What is 3 + 4? <input name='sum'></label><button type='button'>Email me a code instead</button></form><p>Solve the equation shown below.</p><p>What is the size of the picture frame?</p>"],
  "sr-language-page": [`<p>${long}. ${long}.</p>`, "<p>This is the page that you read with a screen reader, and it is in the language that the page declares for you.</p>", "fr"],
  // Screen reader topics from the team's KT sessions.
  "sr-placeholder-label": ['<p><input placeholder="Email address"></p>', '<p><label for="e">Email address</label> <input id="e" placeholder="name@example.com"></p>'],
  "sr-strikethrough": ['<p>Price: <span style="text-decoration:line-through">$40</span> $30</p>', '<p>Price: <s>$40</s> $30</p><p>Old price <span style="text-decoration:line-through">$40</span>, now $30</p>'],
  "sr-layout-relation": ['<div style="width:400px"><p style="margin:0 200px 0 0">Hi, are you free at 3?</p><p style="margin:0 0 0 200px">Yes, see you then.</p><p style="margin:0 200px 0 0">Great, thanks.</p></div>',
    '<div style="width:400px"><p style="margin:0 200px 0 0">Ana: Hi, are you free at 3?</p><p style="margin:0 0 0 200px">You: Yes, see you then.</p><p style="margin:0 200px 0 0">Ana: Great, thanks.</p></div>'],
  "sr-layout-relation replies": ['<div><p>Great article.</p><p style="margin-left:40px">I agree with this.</p><p style="margin-left:80px">Me too, thanks.</p></div>',
    '<ul><li>Great article.<ul><li>I agree with this.<ul><li>Me too, thanks.</li></ul></li></ul></li></ul>'],
  "sr-image-of-text": ['<h2><img alt="Our summer sale starts today" width="300" height="40" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></h2>',
    '<h2>Our summer sale starts today</h2><p><a href="/"><img alt="Acme Shoes" width="80" height="40" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></a></p><img alt="A child laughing on a beach" width="300" height="200" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">'],
  "sr-moving-no-pause": ['<style>@keyframes slide{to{transform:translateX(-50px)}}.ticker{animation:slide 10s linear infinite}.blink{animation:slide 1s 1}</style><p class="ticker">Breaking news: the office opens on Monday</p>',
    '<style>@keyframes slide{to{transform:translateX(-50px)}}.ticker{animation:slide 10s linear infinite}.blink{animation:slide 1s 1}</style><div><p class="ticker">Breaking news: the office opens on Monday</p><button type="button">Pause news ticker</button></div><p class="blink">Saved</p>'],
  "sr-silent-indicator": ['<button type="button">Filters<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#0a0;margin-left:4px"></span></button>',
    '<button type="button" aria-describedby="f">Filters<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#0a0;margin-left:4px"></span></button><p id="f">2 filters applied</p><p><a href="/inbox">Inbox <span style="background:#c00;color:#fff;border-radius:8px;padding:0 4px">3<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">unread</span></span></a></p>'],
  "sr-silent-indicator count": ['<p><a href="/help">Help <span style="background:#c00;color:#fff;border-radius:8px;padding:0 4px">1</span></a></p>', '<p><a href="/help">Help <span style="background:#c00;color:#fff;border-radius:8px;padding:0 4px">1<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">unread notification</span></span></a></p>'],
  "sr-tooltip-not-linked": ['<button>Info</button><div role="tooltip">Opens the help centre</div>', '<button aria-describedby="t">Info</button><div role="tooltip" id="t">Opens the help centre</div>'],
  "sr-chart-data": ['<canvas width="300" height="150"></canvas>', '<canvas width="300" height="150" role="img" aria-label="Sales by month: January 10, February 20"></canvas>'],
  "sr-alt-redundant": ['<img alt="Image of a red bicycle" width="100" height="80" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">',
    '<img alt="A red bicycle" width="100" height="80" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><figure><img alt="" width="100" height="80" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><figcaption>A red bicycle</figcaption></figure>'],
  "sr-alt-long": ['<a href="/"><img alt="Red and white CityLights logo showing the city skyline at night with lights in every window, the river below and the words Welcome to CityLights, the accessible city portal" width="100" height="80" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></a>',
    '<a href="/"><img alt="CityLights home" width="100" height="80" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></a>'],
  "sr-captcha": ['<form><p>Type the words you see</p><input aria-label="Words"><img src="/captcha.png" width="200" height="60"></form>',
    '<p>Contact us by email.</p>'],
  "sr-no-transcript": ['<section><h2>Episode 12: Bees</h2><audio controls src="episode.mp3"></audio></section>', '<section><h2>Episode 12: Bees</h2><audio controls src="episode.mp3"></audio><p><a href="/episode-12-transcript">Read the transcript</a></p></section>'],
  "sr-media-unnamed": ['<div><div><video controls width="320" height="180"></video></div></div>', '<section><h2>Campus tour, 2 minutes</h2><div><div><div><div><div><video controls width="320" height="180"></video></div></div></div></div></div></section>'],
  "sr-control-boundary": ['<form><label>Comment <input style="border:1px solid #dddddd;background:#ffffff"></label></form>', '<form><label>Comment <input style="border:1px solid #767676;background:#ffffff"></label></form>'],
  "sr-sensory-only": ['<form><p>To continue, press the round button.</p><button aria-label="Next">&#9679;</button></form>', '<form><p>To continue, select the checkbox that says "Show preview" at the bottom, then press Next.</p><label><input type="checkbox"> Show preview</label><button>Next</button></form>'],
  "sr-colour-only": ['<form><p>(required fields are in blue)</p><label>Name <input></label></form>', '<form><p>Required fields are marked with an asterisk (*).</p><label>Name * <input required></label></form>'],
  "sr-link-no-context": ['<div><a href="/news">Read more</a></div>', '<p><a href="/news">Read more about the office opening</a></p>'],
};
// Seeded in verify-interact.ts, in the practice site that npm run selftest checks, or in the patterns above.
const interactRules = ["sr-change-on-input", "sr-change-silent", "sr-message-silent", "nav-ambiguous-links", "sr-abbreviation", "sr-decorative-alt", "sr-link-as-button", "sr-no-bypass", "sr-opened-silently", "sr-dialog-role",
  "sr-dialog-focus", "sr-form-message-silent", "sr-error-not-identified", "sr-error-not-associated", "sr-state-not-updated", "sr-route-focus",
  // Seeded on the practice site (a message that vanishes, an app page that keeps its title, a tooltip shown only on hover).
  "sr-message-brief", "sr-route-title",
  // Pages compared with each other, and captions files: unit-tested in test/site-checks.test.ts and test/media-check.test.ts.
  "sr-inconsistent-name", "sr-inconsistent-navigation", "sr-one-way", "sr-repeated-title", "sr-captions-incomplete",
  // Needs veraPDF, so its report reading is unit-tested instead (test/pdf-check.test.ts).
  "pdf-not-accessible",
  // Decided from what VoiceOver or NVDA said: seeded in fixtures/heard.html (test/verify-heard.ts --native) and unit-tested in test/heard-checks.test.ts.
  "sr-tab-silent", "sr-name-not-heard", "sr-label-not-heard", "sr-state-not-heard", "sr-role-in-name", "sr-said-twice", "sr-developer-text", "sr-change-not-heard",
  // AI findings are measured against expert verdicts by src/judgment-agreement.ts instead.
  ...Object.keys(speechRules).filter((rule) => speechRules[rule].ai), "sr-reading-jump", "sr-text-not-read", "sr-control-not-read", "sr-read-without-name", "sr-image-not-read", ...Object.keys(speechRules).filter((rule) => rule.startsWith("kb-")), ...Object.keys(patterns).map((key) => key.split(" ")[0])];
const browser = await chromium.launch();
async function scan<A = undefined>(query: string, prepare?: (arg: A) => void, arg?: A) {
  const page = await browser.newPage();
  await watchStatusMessages(page);
  await page.goto(new URL(`../fixtures/speech.html${query}`, import.meta.url).href);
  await startStatusRecording(page);
  if (prepare) await page.evaluate(prepare as (arg: unknown) => void, arg);
  await page.locator("#save").focus();
  await page.keyboard.press("Enter");
  const result = await scanSpeech(page);
  await page.close();
  assert.deepEqual(result.skipped, []);
  return result.findings;
}

try {
  const bad = await scan("");
  const expected = {
    "sr-label-in-name": "#label", "sr-redundant-image-name": "#stutter", "sr-placeholder-alt": "#file", "sr-exposed-svg": "#icon",
    "sr-clickable-no-role": "#click", "sr-state-not-exposed": "#toggle", "sr-popup-state": "#menu", "sr-tabs-no-selection": "#tabs",
    "sr-hidden-visible-text": "#hidden", "sr-repeated-name": ".remove", "sr-link-no-context": "#vague", "sr-ungrouped-options": "input",
    "sr-symbol-name": "#symbol", "sr-long-heading": "#long", "sr-repeated-heading": "#twin",
    "sr-table-headers": "#table", "sr-visual-heading": "#heading", "sr-heading-name": "#renamed", "sr-visual-list": "#bullets", "sr-language-part": "#foreign",
    "sr-required-state": "#required", "sr-error-not-linked": "#invalid", "sr-silent-status": "#result", "sr-dialog-not-modal": "#dialog",
  };
  // Apps often scroll inside a fixed panel, where most content starts below the window.
  const panel = await scan("", () => {
    document.querySelector<HTMLElement>("main")!.style.cssText = "position:fixed;inset:0 0 auto 0;height:200px;overflow:auto";
  });
  for (const [findings, [rule, selector]] of [bad, panel].flatMap((findings) => Object.entries(expected).map((entry): [typeof bad, [string, string]] => [findings, entry]))) {
    const found = findings.filter((finding) => finding.rule === rule);
    assert.equal(found.length, 1, `${rule} should report its seeded fault once, got ${JSON.stringify(found.map(({ targets }) => targets))}`);
    assert.ok(String(found[0].targets[0]).includes(selector), `${rule} targeted ${found[0].targets[0]}`);
    assert.equal(found[0].result, speechRules[rule].result);
  }

  assert.deepEqual((await scan("?good")).map(({ rule, summary }) => `${rule}: ${summary}`), [], "The corrected page must be silent");

  const late = await scan("?good", () => {
    document.title = "React App";
    document.querySelector<HTMLElement>("#save")!.addEventListener("click", () => {
      const toast = document.createElement("div");
      toast.setAttribute("role", "status");
      toast.textContent = "Link copied";
      document.querySelector<HTMLElement>("main")!.append(toast);
    });
  });
  const reactPage = await scan("?good", () => {
    document.title = "[INSERT TITLE HERE]";
    document.querySelector<HTMLElement>("main")!.insertAdjacentHTML("beforeend", `<div id="edit" tabindex="0"><b>Edit</b></div>
      <div id="wrapper"><button>Real button</button></div><p><img alt="decorative icon" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></p><div class="Card__heading">Round one</div><div class="footer__title">Contact us or <a href="#b">start a trial</a></div>
      <div style="font-size:24px">.<p style="font-size:16px">${"Long body text inside a large container. ".repeat(20)}</p></div>
      <div style="position:relative;width:200px;height:40px;overflow:hidden"><div class="Card__heading" style="position:absolute;left:400px">Hidden slide</div></div>`);
    for (const id of ["edit", "wrapper"]) Object.assign(document.getElementById(id)!, { __reactProps$test: { onClick() {} } });
  });
  assert.deepEqual(reactPage.map(({ rule }) => rule).sort(), ["sr-clickable-no-role", "sr-default-title", "sr-placeholder-alt", "sr-visual-heading"],
    "React handlers count as clickable, except on a wrapper around a real control");
  // A grid of figures with labels in td cells, as on the UW Accessible University demo, has no headers.
  const figures = await scan("?good", (headed: boolean) => {
    const cell = headed ? "th" : "td";
    document.querySelector<HTMLElement>("main")!.insertAdjacentHTML("beforeend", `<table id="enrolment"><tr><${cell}></${cell}><${cell}>Last year</${cell}><${cell}>This year</${cell}></tr>
      <tr><${cell}>Undergraduate</${cell}><td>1481</td><td>1500</td></tr><tr><${cell}>Graduate</${cell}><td>310</td><td>350</td></tr><tr><${cell}>Total</${cell}><td>1791</td><td>1850</td></tr></table>`);
  }, false);
  assert.deepEqual(figures.map(({ rule, targets }) => `${rule} ${targets[0]}`), ["sr-table-headers #enrolment"], "A grid of figures with no header cells");
  assert.match(figures[0].summary, /grid of figures/);
  assert.deepEqual(await scan("?good", (headed: boolean) => {
    const cell = headed ? "th" : "td";
    document.querySelector<HTMLElement>("main")!.insertAdjacentHTML("beforeend", `<table id="enrolment"><tr><${cell}></${cell}><${cell}>Last year</${cell}><${cell}>This year</${cell}></tr>
      <tr><${cell}>Undergraduate</${cell}><td>1481</td><td>1500</td></tr><tr><${cell}>Graduate</${cell}><td>310</td><td>350</td></tr><tr><${cell}>Total</${cell}><td>1791</td><td>1850</td></tr></table>`);
  }, true), [], "The same table with th cells is fine");
  // A logotype and a photograph are not images of text to replace (W3C demo: toplogo.png, a portrait JPEG).
  assert.deepEqual(await scan("?good", () => {
    document.querySelector<HTMLElement>("main")!.insertAdjacentHTML("beforeend", `<h2><img alt="Citylights: your access to the city" width="300" height="40" src="/img/toplogo.png"></h2>
      <h2><a href="/people/clara"><img alt="Clara Frost, violinist" width="120" height="90" src="/img/clara-portrait.jpg"></a></h2>`);
  }), [], "A logo file and a JPEG photo are not reported as images of text");
  // The visible label must appear in the name as written, word for word (W3C ACT rule 2ee8b8, which the CI gate holds
  // at 100%): an added word ("Download the specification") or symbols read as words ("11×3=33") fail, and so do
  // Apple's buy buttons, where "128 GB 2 … /mo." is named "128GB Footnote 2 … per month".
  const spelled = await scan("?good", () => {
    document.querySelector<HTMLElement>("main")!.insertAdjacentHTML("beforeend", `<button id="storage" aria-label="128GB Footnote 2 Buy from $449 or $37.41 per month for 12 mo.">128 GB <sup>2</sup> Buy from $449 or $37.41 /mo. for 12 mo.</button>
      <button id="wrong" aria-label="Send">Save draft</button><button id="spec" aria-label="Download the specification">Download specification</button>
      <button id="sum" aria-label="11 times 3 equals 33">11×3=33</button>`);
  });
  assert.deepEqual(spelled.filter(({ rule }) => rule === "sr-label-in-name").map(({ targets }) => targets[0]).sort(), ["#spec", "#storage", "#sum", "#wrong"], "A label changed in its words fails");
  const changing = await scan("?good", () => {
    const link = document.querySelector<HTMLElement>("main a")!;
    link.innerHTML = '<img alt="icecream.jpg" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';
    let count = 0;
    setInterval(() => document.querySelector<HTMLElement>("main")!.insertAdjacentHTML("beforeend", `<button>Item ${count++}</button>`), 1);
  });
  assert.deepEqual(changing.map(({ rule, checkpoint }) => [rule, checkpoint]), [["sr-placeholder-alt", "1.1.1.a"]],
    "A page that keeps changing must still be scanned, and a linked image is an active image");
  assert.deepEqual(late.map(({ rule }) => rule).sort(), ["sr-default-title", "sr-late-live-region"]);
  assert.deepEqual(new Set([...Object.keys(expected), ...late.map(({ rule }) => rule), ...interactRules]), new Set(Object.keys(speechRules)), "Every rule needs a seeded fault");

  const single = await browser.newPage();
  const markup = async (body: string, lang = "en") => {
    await single.setContent(`<!doctype html><html lang="${lang}"><title>Pattern check</title><main><h1>Pattern</h1>${body}</main></html>`);
    const { findings, skipped } = await scanSpeech(single);
    assert.deepEqual(skipped, []);
    return findings.map(({ rule }) => rule);
  };
  for (const [key, [faulty, corrected, lang]] of Object.entries(patterns)) {
    const rule = key.split(" ")[0];
    assert.deepEqual(await markup(faulty, lang), [rule], `${key} must find its fault and nothing else`);
    assert.deepEqual(await markup(corrected), [], `${key} must accept the corrected markup`);
  }
  const details = async (body: string) => {
    await single.setContent(`<!doctype html><html lang="en"><title>Label check</title><main><h1>Label</h1>${body}</main></html>`);
    const { findings, skipped } = await scanSpeech(single);
    assert.deepEqual(skipped, []);
    return findings.map(({ rule, result }) => `${rule} ${result}`);
  };
  assert.deepEqual(await details(`<style>.i{font-family:'Material Icons'}</style><button class="i" aria-label="Find">search</button>
    <button aria-label="Search by date">Search by date (YYYY-MM-DD)</button><button aria-label="Next">Next…</button>
    <button aria-label="Save draft"><b>S</b>ave draft</button><button aria-label="Close">x</button>`), [], "These labels match their names");
  assert.deepEqual(await details('<a href="/i" aria-label="Discover Italy">Discover It</a>'), ["sr-label-in-name needs-review"]);
  // Check boxes for one question with a name each that shares a start (UW demo: major_cs, major_eng) form a group.
  const boxes = (inner: string) => `<!doctype html><html lang="en"><title>Boxes</title><main><h1>Apply</h1><p>Intended major:</p>${inner}</main></html>`;
  const majors = '<label><input type="checkbox" name="major_cs"> Computer science</label><label><input type="checkbox" name="major_eng"> Engineering</label><label><input type="checkbox" name="major_econ"> Economics</label>';
  for (const [inner, expected] of [[majors, 1], [`<fieldset><legend>Intended major</legend>${majors}</fieldset>`, 0],
    ['<label><input type="checkbox" name="terms"> I agree</label><label><input type="checkbox" name="news"> Send news</label>', 0]] as const) {
    await single.setContent(boxes(inner));
    assert.equal((await scanSpeech(single)).findings.filter(({ rule }) => rule === "sr-ungrouped-options").length, expected, inner.slice(0, 60));
  }
  // Short forms along the edges of a grid of figures are its headers, so they need an expansion too (UW demo).
  await single.setContent(`<!doctype html><html lang="en"><title>Grid</title><main><h1>Enrollment</h1><table id="enrollment">
    <tr><td>Year</td><td>CS</td><td>Eng</td><td>Eco</td></tr><tr><td>2024</td><td>120</td><td>95</td><td>80</td></tr><tr><td>2025</td><td>130</td><td>99</td><td>85</td></tr><tr><td>2026</td><td>140</td><td>101</td><td>90</td></tr></table></main></html>`);
  assert.ok((await scanSpeech(single)).findings.some(({ rule }) => rule === "sr-abbreviation"), "CS, Eng and Eco along the grid's edge need an expansion");
  // An advert written into a blank frame on the page's own origin is not scanned (NPR's Google ad frames).
  await single.setContent(`<!doctype html><html lang="en"><title>Ad frame</title><main><h1>News</h1>
    <iframe id="google_ads_iframe_/6735/npr_0" title="3rd party ad content" srcdoc="<div onclick='go()' style='cursor:pointer'>Buy now</div><a href='/x'><img src='a.gif'></a>"></iframe></main></html>`);
  await single.frames()[1]?.waitForLoadState();
  const advert = await scanSpeech(single);
  assert.equal(advert.outside, 1, "The advert frame is counted as not tested");
  assert.ok(advert.findings.every(({ frame }) => frame === single.mainFrame()), "Nothing inside the advert frame is reported");
  assert.deepEqual(await details(`<a href="/a">build(deps-dev): bump the group</a><a href="/b" aria-label="build(deps-dev): bump two">build(deps-dev): bump two</a>
    <a href="/c">A story <b>about</b><span> names</span></a>`), [], "Brackets and inline markup in matching names are fine");
  assert.deepEqual(await details('<button aria-label="W3.CSS"><span aria-hidden="true">W3</span> W3.CSS</button>'), ["sr-label-in-name needs-review"]);
  assert.deepEqual(await details('<a href="/c">Read <span aria-hidden="true">this</span> story</a>'), ["sr-label-in-name needs-review", "sr-hidden-visible-text needs-review"]);
  assert.deepEqual(await details('<button data-state="closed">Tooltip trigger</button>'), [], "A closed tooltip is not a hidden state");
  assert.deepEqual(await details('<a role="button" href="/a">Exercises</a><a href="/b">Exercises</a>'), [], "A button and a link can share a name");
  assert.deepEqual(await details('<div style="display:flex;flex-direction:column-reverse"><p>Second step</p><p>First step</p></div>'), ["sr-reading-order advisory"]);
  const dot = '<img alt="The Podcast" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';
  assert.deepEqual(await details(`<a href="/p" aria-label="The Podcast, part 1, audio">${dot}The Podcast, part 1</a>`), [], "A label on the control replaces the image text");
  // Voice Control matches the start of the name, so a label that only contains the visible text is advisory.
  assert.deepEqual(await details(`<a href="/p" aria-label="Audio: The Podcast, part 1">${dot}The Podcast, part 1</a>`), ["sr-voice-control-name advisory"]);
  assert.deepEqual(await details(`<a href="/p">${dot}The Podcast</a>`), ["sr-redundant-image-name advisory"]);
  assert.deepEqual(await details('<a href="/in" title="Company on LinkedIn">\uF0E1</a>'), [], "The title is spoken");
  assert.deepEqual(await details('<a href="/in">\uF0E1</a>'), ["sr-symbol-name needs-review"]);
  assert.deepEqual(await details('<div onclick="1" class="row">One</div>'.repeat(5)), ["sr-clickable-no-role needs-review"], "Repeated rows are one finding");
  assert.deepEqual(await details('<a href="/i" aria-label="Proceed">Submit</a>'), ["sr-label-in-name fail"]);
  assert.deepEqual(await details('<form><div id="error">Please fill the field correctly.</div><label>Surname <input></label></form>'), ["sr-error-not-identified needs-review"]);
  const drawing = (second: string) => `<svg width="200" height="100"><a href="/rules"><text x="5" y="20">Rules</text></a><a href="${second}"><text x="5" y="60">Rules</text></a></svg>`;
  assert.deepEqual(await details(drawing("/rules")), [], "SVG links to one destination are fine");
  assert.deepEqual(await details(drawing("/other")), ["sr-link-purpose needs-review"]);
  assert.deepEqual(await details('<a href="http://[bad">Broken address</a>'), [], "A malformed address must not stop the scan");
  // A web component that does not display its light children must not stop the scan.
  await single.setContent('<!doctype html><html lang="en"><title>Component</title><main><h1>Component</h1><div id="host"><a href="/x">Unslotted</a></div><button aria-label="Proceed">Submit</button></main></html>');
  await single.evaluate(() => { document.querySelector<HTMLElement>("#host")!.attachShadow({ mode: "open" }).innerHTML = "<p>Shadow content</p>"; });
  const component = await scanSpeech(single);
  assert.deepEqual([component.skipped, component.findings.map(({ rule }) => rule)], [[], ["sr-label-in-name"]]);
  // Many small buttons must not make ordinary text look large.
  const toolbar = Array.from({ length: 80 }, (_, index) => `<button style="font-size:12px">Tool number ${index}</button>`).join("");
  assert.deepEqual(await details(`<p>Reverse a list</p><p>Sort a list</p>${toolbar}`), [], "Button text does not set the normal text size");
  assert.deepEqual(await details(`<p>Read the question before you start writing code.</p><div style="font-size:24px">Round one</div>${toolbar}`), ["sr-visual-heading needs-review"]);
  // Without a declared language, only a passage that differs from the rest of the page is worth reporting.
  assert.deepEqual(await markup("<p>Please treat this address as you would your password and do not share it with other people.</p>", ""), []);
  await single.setContent(`<html lang="en"><title>Pictures</title><img alt="Sale" width="80" height="40" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">
    <a href="/home" aria-label="Home"><img alt="" width="80" height="40" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></a></html>`);
  assert.deepEqual((await scanSpeech(single)).inventory.map(({ text }) => text), ["Sale"]);
  await single.close();

  const ledger = speechLedger([asCheck({ checkpoint: "2.5.3.a", result: "fail" }), asCheck({ checkpoint: "1.1.1.a", result: "advisory" })]);
  assert.equal(ledger.find(({ id }) => id === "2.5.3.a")!.result, "fail");
  assert.equal(ledger.find(({ id }) => id === "4.1.3.a")!.result, "manual-required");
  assert.ok(ledger.every(({ result }) => result !== "pass"), "The scan must never claim a screen reader pass");
  const fixture = await readFile(new URL("../fixtures/speech.html", import.meta.url));
  const server = createServer((request, response) => {
    const signedIn = request.headers.cookie === "auditRole=candidate";
    if (request.url === "/late") {
      response.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><html lang="en"><title>Late content</title><main><h1>Late content</h1></main><script>
        let added = 0;
        const timer = setInterval(() => {
          document.querySelector("main").insertAdjacentHTML("beforeend", '<button aria-label="Proceed">Submit ' + added + '</button>');
          if (++added === 4) clearInterval(timer);
        }, 400);</script></html>`);
      return;
    }
    if (request.url === "/broken") {
      response.writeHead(200, { "Content-Type": "text/html" }).end('<!doctype html><html lang="en"><title>Broken scan</title><script>window.axe = { commons: {} }</script><main><h1>Broken scan</h1></main></html>');
      return;
    }
    const body = request.url === "/candidate" && !signedIn ? "<!doctype html><title>Sign in</title><button>Sign in</button>" : fixture;
    response.writeHead(200, { "Content-Type": "text/html" }).end(body);
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const temporary = await mkdtemp(join(tmpdir(), "deque-speech-"));
  try {
    const states = await writeJson(join(temporary, "states.json"), [
      { name: "After saving", actions: [{ role: "button", name: "Save notes", ready: "#result:not(:empty)" }] },
    ]);
    const report = join(temporary, "out.json");
    const child = spawn(process.execPath, ["src/discover.ts", "--url", `http://127.0.0.1:${portOf(server)}/`, "--states", states, "--report", report], { stdio: "inherit" });
    const [code] = await once(child, "close");
    assert.equal(code, 1, "Seeded failures should exit with a failed scan");
    const [run] = await readJson<Run[]>(report);
    const status = run.checks.find(({ id }) => id === "sr-silent-status");
    assert.equal(status?.result, "needs-review", "Discovery must record messages that appear after an action");
    assert.ok(run.navigation.find(({ number }) => number === status!.step)!.elementScreenshot);

    const sheet = (await XlsxPopulate.fromFileAsync(join(temporary, "out-violations.xlsx"))).sheet("Violations");
    const rows = sheet.usedRange().value();
    const row = (id: string) => rows.find(([rule]) => rule === id)!;
    assert.deepEqual([row("sr-silent-status")[6], row("sr-silent-status")[20]], ["Yes", "Needs Review"]);
    assert.deepEqual([row("sr-label-in-name")[6], row("sr-label-in-name")[20]], ["No", "Violation"]);
    assert.match(String(row("sr-label-in-name")[21]), /Deque checkpoint 2\.5\.3\.a\nFix\n1\. Remove the aria-label/);
    const html = await readFile(join(temporary, "out.html"), "utf8");
    assert.match(html, /Check with a screen reader/);

    const cookie = { name: "auditRole", value: "candidate", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" };
    const signedIn = await writeJson(join(temporary, "candidate.json"), { cookies: [cookie], origins: [] });
    const expired = await writeJson(join(temporary, "expired.json"), { cookies: [], origins: [] });
    const discover = async (name: string, ...options: string[]) => {
      const output = join(temporary, `${name}.json`);
      const process_ = spawn(process.execPath, ["src/discover.ts", "--url", `http://127.0.0.1:${portOf(server)}/candidate`, "--report", output, ...options], { stdio: "inherit" });
      const [exit] = await once(process_, "close");
      return { exit, run: exit === 2 && !options.includes("--landing-ready") ? null : (await readJson<Run[]>(output))[0] };
    };
    const [privateRun, maskedRun, expiredRun, unguarded] = await Promise.all([
      discover("private", "--role", "candidate", "--landing-ready", "#save", "--storage-state", signedIn),
      discover("masked", "--role", "candidate", "--landing-ready", "#save", "--storage-state", signedIn, "--masked-evidence"),
      discover("expired", "--role", "candidate", "--landing-ready", "#save", "--storage-state", expired),
      discover("unguarded", "--role", "candidate", "--storage-state", signedIn),
    ]);
    const late = join(temporary, "late.json");
    await once(spawn(process.execPath, ["src/discover.ts", "--url", `http://127.0.0.1:${portOf(server)}/late`, "--report", late], { stdio: "inherit" }), "close");
    assert.equal((await readJson<Run[]>(late))[0].checks.filter(({ id }) => id === "sr-label-in-name").length, 4, "Content rendered after load must be scanned");
    const broken = join(temporary, "broken.json");
    const [brokenExit] = await once(spawn(process.execPath, ["src/discover.ts", "--url", `http://127.0.0.1:${portOf(server)}/broken`, "--report", broken], { stdio: "inherit" }), "close");
    assert.equal(brokenExit, 2, "A screen reader scan that did not run must not look complete");
    assert.equal((await readJson<Run[]>(broken))[0].checkpoints!.find(({ id }) => id === "4.1.2.a")!.result, "blocked");
    const label = ({ run }: { run: Run | null }) => run!.checks.find(({ id }) => id === "sr-label-in-name")!;
    assert.equal(privateRun.exit, 1);
    assert.equal(privateRun.run!.role, "candidate");
    assert.equal(label(privateRun).summary, "Restricted evidence");
    assert.ok(privateRun.run!.navigation.every(({ screenshot }) => !screenshot));
    assert.match(String(label(maskedRun).summary), /Submit code/);
    assert.equal(expiredRun.exit, 2, "An expired session must be blocked, not audited as the sign-in page");
    assert.equal(expiredRun.run!.checks.length, 0);
    assert.equal(unguarded.exit, 2, "A saved session needs a signed-in readiness check");
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(temporary, { recursive: true, force: true });
  }
  console.log(`Verified ${Object.keys(speechRules).length} screen reader rules against faulty and corrected markup.`);
} finally {
  await browser.close();
}
