import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { baseUrl, targetUrl } from "../src/files.ts";
import { fillAddress } from "../src/roles.ts";
import { signInSettings } from "../src/sign-in.ts";
import { planSchema } from "../src/checkpoints.ts";

test("relative addresses start from BASE_URL", () => {
  const env = { BASE_URL: "https://staging.example.com/app" };
  assert.equal(baseUrl(env)!.href, "https://staging.example.com/app/");
  assert.equal(targetUrl("dashboard", env).href, "https://staging.example.com/app/dashboard");
  assert.equal(targetUrl("/work/login", env).href, "https://staging.example.com/work/login");
  assert.equal(targetUrl("https://other.example.com/x", env).href, "https://other.example.com/x");
  assert.equal(targetUrl(undefined, env), null);
  assert.throws(() => targetUrl("dashboard", {}), /set BASE_URL/);
  assert.throws(() => targetUrl("file:///etc/passwd", env), /HTTP or HTTPS/);
  assert.throws(() => targetUrl("https://user:secret@example.com/", env), /without embedded credentials/);
});

test("captured values fill a role's address, and a missing one is an error", () => {
  assert.equal(fillAddress("{interviewLink}", { interviewLink: "https://x.example/i/1" }), "https://x.example/i/1");
  assert.equal(fillAddress("/rooms/{room}/join", { room: "42" }), "/rooms/42/join");
  assert.throws(() => fillAddress("{interviewLink}", {}), /has not been captured/);
});

test("sign-in settings default to the HackerRank ids and read only the environment", () => {
  const settings = signInSettings({});
  assert.equal(settings.loginUrl, "/work/login");
  assert.equal(settings.selectors.emailField, "#input-email");
  assert.equal(settings.selectors.passwordField, "#input-password");
  assert.equal(settings.selectors.submit, "button[type=submit]");
  assert.equal(settings.interviewerSessionFile, ".auth/interviewer.json");
  const custom = signInSettings({ HR_LOGIN_URL: "/login", HR_EMAIL_SELECTOR: "#email", CANDIDATE_URL: "https://x.example/i/1" });
  assert.equal(custom.loginUrl, "/login");
  assert.equal(custom.selectors.emailField, "#email");
  assert.equal(custom.candidateUrl, "https://x.example/i/1");
});

test("a journey with roles names a role on every step and captures before it uses a value", () => {
  const practice = JSON.parse(readFileSync(new URL("../cases/practice-two-roles.json", import.meta.url), "utf8"));
  assert.equal(planSchema.safeParse(practice).success, true);
  const issues = (plan: unknown) => planSchema.safeParse(plan).error?.issues.map(({ message }) => message) ?? [];
  const roles = { interviewer: { url: "dashboard", signIn: "interviewer" }, candidate: { url: "{link}", signIn: "candidate" } };
  assert.deepEqual(issues({ name: "x", roles, steps: [{ key: "Tab", focus: "#a" }] }), ["In a journey with roles, every step names its role."]);
  assert.deepEqual(issues({ name: "x", roles, steps: [{ role: "boss", key: "Tab", focus: "#a" }] }), ['"boss" is not one of the roles.']);
  assert.deepEqual(issues({ name: "x", roles, steps: [{ role: "candidate", key: "Tab", focus: "#a" }, { role: "interviewer", capture: { name: "link", selector: "#l" } }] }),
    ["{link} is not captured before the first candidate step."]);
  assert.deepEqual(issues({ name: "x", steps: [{ capture: { name: "link", selector: "#l" } }] }), ["A capture step needs roles."]);
  assert.equal((planSchema.parse({ name: "x", roles, steps: [{ role: "interviewer", capture: { name: "link", selector: "#l" } }, { role: "candidate", key: "Tab", focus: "#b" }] }).steps[0] as { capture: { attribute: string } }).capture.attribute, "text");
});
