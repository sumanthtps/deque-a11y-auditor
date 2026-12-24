import assert from "node:assert/strict";
import { test } from "node:test";
import { plan, setEnvValue, siteAddress } from "../src/start.ts";

test("npm start saves an answer in .env in place, quoted when it must be", () => {
  assert.equal(setEnvValue("BASE_URL=https://staging.example.com\nA11Y_PAGE=/\n", "BASE_URL", "https://qa.mysite.com"), "BASE_URL=https://qa.mysite.com\nA11Y_PAGE=/\n");
  assert.equal(setEnvValue("A=1", "A11Y_TEST_SITE", "qa.mysite.com"), "A=1\nA11Y_TEST_SITE=qa.mysite.com\n");
  assert.equal(setEnvValue("", "A11Y_PAGE", "/work interviews#top"), 'A11Y_PAGE="/work interviews#top"\n');
});

test("npm start takes a site address the way people type it", () => {
  assert.equal(siteAddress("staging.mysite.com"), "https://staging.mysite.com");
  assert.equal(siteAddress(" http://localhost:3000/ "), "http://localhost:3000");
  assert.equal(siteAddress("127.0.0.1:8080/app/"), "http://127.0.0.1:8080/app/");
  assert.equal(siteAddress("https://qa.mysite.com/app"), "https://qa.mysite.com/app");
  assert.equal(siteAddress(""), null);
  assert.equal(siteAddress("ftp://files.mysite.com"), null);
});

test("npm start says what will happen before it runs", () => {
  const signedIn = plan({ BASE_URL: "https://qa.mysite.com", A11Y_PAGE: "/work", HR_INTERVIEWER_EMAIL: "a", HR_INTERVIEWER_PASSWORD: "b" }, { reader: "VoiceOver" }).join("\n");
  assert.match(signedIn, /1\. Sign in as the interviewer/);
  assert.match(signedIn, /Start at \/work on https:\/\/qa\.mysite\.com and find up to 20 pages/);
  assert.match(signedIn, /VoiceOver reads the first 5 pages out loud/);
  assert.match(signedIn, /results\/auto\/index\.html/);
  const quiet = plan({ BASE_URL: "https://qa.mysite.com", A11Y_PRESS_CONTROLS: "off", A11Y_SCREEN_READER: "off" }, { reader: "NVDA" }).join("\n");
  assert.match(quiet, /signed out/);
  assert.match(quiet, /without pressing anything/);
  assert.match(quiet, /No screen reader this time/);
});
