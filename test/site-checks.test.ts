import assert from "node:assert/strict";
import { test } from "node:test";
import { addSiteFindings, siteFindings, type SitePage } from "../src/site-checks.ts";
import { asRuns } from "./helpers.ts";

const page = (name: string, { title = name, heading = name, links = [], controls = [] }: Partial<SitePage> = {}): SitePage => ({ case: `/${name}`, url: `https://shop.test/${name}`, title, heading, links, controls });
const link = (name: string, path: string) => ({ name, href: `https://shop.test${path}` });

test("a link to one page named differently on two pages is reported once", () => {
  const found = siteFindings([
    page("home", { links: [link("Pricing", "/pricing"), link("Home", "/")] }),
    page("about", { links: [link("Plans", "/pricing"), link("Home", "/")] }),
    page("help", { links: [link("Plans", "/pricing/")] }),
  ]);
  assert.deepEqual(found.map(({ rule, pages }) => [rule, pages]), [["sr-inconsistent-name", ["/home", "/about"]]]);
  assert.match(found[0].summary, /"Pricing" on \/home, but "Plans" on \/about/);
});

test("only links in the repeated header, navigation or footer are compared, and never a link to a place on the page", () => {
  assert.deepEqual(siteFindings([
    page("home", { links: [{ ...link("Skip to content", "/"), inPage: true }, link("W3C", "/"), { ...link("Content categories", "/guides/categories"), shared: false }] }),
    page("about", { links: [link("W3C logo", "/"), { ...link("sectioning content", "/guides/categories"), shared: false }] }),
  ]), []);
});

test("names that share one wording, or differ only in a count, are consistent", () => {
  assert.deepEqual(siteFindings([
    page("home", { links: [link("Cart (2)", "/cart"), link("Acme logo", "/"), link("Home", "/")] }),
    page("about", { links: [link("Cart (3)", "/cart"), link("Home", "/")] }),
  ]), []);
  assert.deepEqual(siteFindings([
    page("article", { controls: [{ key: "#languages", name: "27 languages" }] }),
    page("help", { controls: [{ key: "#languages", name: "1 language" }] }),
  ]), [], "A count that turns one word into many is the same name");
});

test("a control with one id named differently on two pages is reported", () => {
  const found = siteFindings([
    page("tests", { controls: [{ key: "#create", name: "Create Interview" }] }),
    page("interviews", { controls: [{ key: "#create", name: "New interview" }] }),
  ]);
  assert.deepEqual(found.map(({ rule }) => rule), ["sr-inconsistent-name"]);
});

test("one title on pages with different headings is reported; the same page twice is not", () => {
  const found = siteFindings([
    page("interviews", { title: "Interviews | Acme", heading: "Interviews" }),
    page("scorecards", { title: "Interviews | Acme", heading: "Scorecards" }),
    page("unique", { title: "Templates | Acme", heading: "Templates" }),
  ]);
  assert.deepEqual(found.map(({ rule, pages }) => [rule, pages]), [["sr-repeated-title", ["/interviews", "/scorecards"]]]);
  assert.deepEqual(siteFindings([
    { ...page("a", { title: "Shop" }), url: "https://shop.test/list?page=1" },
    { ...page("b", { title: "Shop" }), url: "https://shop.test/list?page=2", heading: "a" },
  ]), [], "Pages that differ only in the query string are one page");
  const unheaded = siteFindings([page("home", { title: "Welcome to CityLights!", heading: "" }), page("news", { title: "Welcome to CityLights!", heading: "" })]);
  assert.deepEqual(unheaded.map(({ rule, pages }) => [rule, pages]), [["sr-repeated-title", ["/home", "/news"]]], "With no headings, nothing tells the pages apart (W3C demo)");
  assert.match(unheaded[0].summary, /none has a heading/);
});

test("findings join the run of the page they name, with no screenshot", () => {
  const runs = asRuns([{ case: "/home", navigation: [], checks: [], result: "scan-complete" }, { case: "/about", navigation: [], checks: [], result: "scan-complete" }]);
  addSiteFindings(runs, [{ rule: "sr-inconsistent-name", page: "/about", pages: ["/home", "/about"], summary: "A link differs." }]);
  assert.equal(runs[0].checks.length, 0);
  const [check] = runs[1].checks;
  assert.equal(check.id, "sr-inconsistent-name");
  assert.equal(check.result, "needs-review");
  assert.equal(check.checkpoint, "3.2.4");
  assert.equal(check.foundBy, "Comparing pages");
  assert.equal(runs[1].navigation![0].number, check.step);
  assert.equal(runs[1].result, "scan-complete", "A finding for review does not fail the page");
});

test("repeated navigation in a different order on two pages is reported; added, missing or current-page links are not", () => {
  const nav = (...paths: string[]) => paths.map((path) => link(path.slice(1) || "Home", path));
  const found = siteFindings([
    page("home", { links: nav("/", "/tickets", "/survey", "/help") }),
    page("news", { links: nav("/", "/survey", "/tickets", "/help") }),
  ]);
  assert.deepEqual(found.map(({ rule, pages }) => [rule, pages]), [["sr-inconsistent-navigation", ["/home", "/news"]]]);
  assert.match(found[0].summary, /"tickets" comes before "survey" on \/home, but after it on \/news/);
  assert.deepEqual(siteFindings([
    page("home", { links: nav("/", "/news", "/tickets", "/survey", "/help") }),
    page("news", { links: [...nav("/", "/tickets", "/survey", "/extra"), link("News", "/news")] }),
  ]), [], "A link added, a link missing, and the current page moved to the footer keep the order");
  assert.deepEqual(siteFindings([
    page("home", { links: [...nav("/a", "/b", "/c"), { ...link("Story", "/c"), shared: false }] }),
    page("news", { links: [{ ...link("Story", "/c"), shared: false }, ...nav("/a", "/b", "/c")] }),
  ]), [], "Links in the content are not navigation");
  assert.deepEqual(siteFindings([
    page("home", { links: [...nav("/a", "/b", "/c"), { ...link("Legal", "/legal"), menu: false }, { ...link("Terms", "/terms"), menu: false }] }),
    page("news", { links: [...nav("/a", "/b", "/c"), { ...link("Terms", "/terms"), menu: false }, { ...link("Legal", "/legal"), menu: false }] }),
  ]), [], "Footer links outside a navigation region can change with the page");
  assert.deepEqual(siteFindings([
    page("home", { links: nav("/app", "/a", "/b", "/policies") }),
    page("cookies", { links: [link("Policies", "/policies"), ...nav("/app", "/a", "/b", "/policies")] }),
  ]), [], "A destination linked twice on a page (a breadcrumb and the menu) is left out of its order");
});

test("pages whose only way in is the menu are flagged once; a search field, site map, or short visit is not", () => {
  const menu = ["/", "/news", "/tickets", "/survey", "/help"].map((path) => link(path.slice(1) || "Home", path));
  const found = siteFindings([page("home", { links: menu }), page("news", { links: menu }), page("tickets", { links: menu })]);
  assert.deepEqual(found.map(({ rule, pages }) => [rule, pages]), [["sr-one-way", ["/home", "/news", "/tickets"]]]);
  assert.deepEqual(siteFindings([page("home", { links: menu }), { ...page("news", { links: menu }), search: true }, page("tickets", { links: menu })]), [], "A search field on one page");
  assert.deepEqual(siteFindings([page("home", { links: [...menu, link("Site map", "/sitemap")] }), page("news", { links: menu }), page("tickets", { links: menu })]), [], "A site map link");
  assert.deepEqual(siteFindings([page("home", { links: menu }), page("news", { links: menu })]), [], "Two pages are too few to judge");
});
