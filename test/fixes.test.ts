import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTag, startTag, suggestFix } from "../src/fixes.ts";
import { asCheck } from "./helpers.ts";

// A finding holds only the fields the fix reads.
const fix = (check: object) => suggestFix(asCheck(check));

test("the opening tag is read and written back with its attributes", () => {
  const tag = startTag('<input id="q" type="text" required>');
  assert.deepEqual(tag, { tag: "input", attributes: { id: "q", type: "text", required: "" }, text: "", inner: null });
  assert.equal(buildTag("input", { ...tag!.attributes, "aria-label": 'Say "hi"' }), '<input id="q" type="text" required aria-label="Say &quot;hi&quot;">');
  assert.equal(buildTag("button", { type: "button" }, "Go"), '<button type="button">Go</button>');
});

test("each planted bug gets the fix that matches it, filled in from the element", () => {
  const label = fix({ id: "label", rule: {}, sourceCode: '<input id="q" type="text">' });
  assert.match(label!.after, /<label for="q">.*<\/label>\n<input id="q" type="text">/);
  const mismatch = fix({ id: "sequence-label-in-name", rule: {}, sourceCode: '<input id="shortlist" type="checkbox" aria-label="Miscellaneous option">', summary: 'The visible label "Shortlisted only" is not part of the accessible name "Miscellaneous option".' });
  assert.match(mismatch!.after, /aria-label="Shortlisted only, miscellaneous option"/);
  assert.match(fix({ id: "tabindex", rule: {}, sourceCode: '<a href="/c" tabindex="1">Third link</a>' })!.after, /^<a href="\/c">Third link<\/a>$/);
  assert.match(fix({ id: "sr-message-silent", rule: {}, sourceCode: '<div id="toast">Search saved</div>' })!.after, /role="status"/);
  assert.match(fix({ id: "kb-focus-return", rule: {} })!.after, /opener\.focus\(\)/);
  assert.match(fix({ id: "kb-skip-link", rule: {}, sourceCode: '<a href="#content">Skip to content</a>' })!.after, /<main id="main" tabindex="-1">/);
  assert.match(fix({ id: "nav-ambiguous-links", rule: {}, sourceCode: '<a href="/news/1">Read more</a>' })!.after, /Read more<span class="visually-hidden">/);
  assert.match(fix({ id: "kb-reflow-order", rule: {} })!.after, /column-reverse/);
  assert.equal(fix({ id: "color-contrast", rule: {}, sourceCode: "<p>x</p>" }), null, "rules without a template keep the written guidance");
});

test("a fix keeps the element's content and does not encode entities twice", () => {
  const link = fix({ id: "tabindex", rule: {}, sourceCode: '<a href="/s?a=1&amp;b=2" tabindex="2"><img src="x.png" alt="Search"></a>' });
  assert.equal(link!.after, '<a href="/s?a=1&amp;b=2"><img src="x.png" alt="Search"></a>');
  const select = fix({ id: "label-content-name-mismatch", rule: {}, sourceCode: '<select aria-label="Pick"><option>One</option><option>Two</option></select>', summary: 'visible label "Size"' });
  assert.match(select!.after, /<option>One<\/option><option>Two<\/option><\/select>$/);
  const button = fix({ id: "sequence-label-in-name", rule: {}, sourceCode: '<button aria-label="Close dialog">Done</button>', summary: 'The visible label "Done" is not part of the accessible name "Close dialog".' });
  assert.equal(button!.after, '<button aria-label="Done, close dialog">Done</button>');
  // Source code cut short has no closing tag, so only its text is kept.
  assert.match(fix({ id: "tabindex", rule: {}, sourceCode: '<a href="/c" tabindex="1"><span>Third</span> link and more' })!.after, /^<a href="\/c">Third link and more<\/a>$/);
});
