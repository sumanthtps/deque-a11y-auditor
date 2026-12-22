import assert from "node:assert/strict";
import { test } from "node:test";
import { MockLanguageModelV3 } from "ai/test";
import { approveDraft, draftPlan } from "../src/planner.ts";

const catalog = { refresh: { selector: "#refresh", purpose: "Refresh button" } };
const description = "Press Tab and expect focus on the Refresh button. It should announce Refresh, button.";
const baseStep = {
  key: "Tab",
  focusTarget: "refresh",
  control: { name: ["Refresh"], role: ["button"], state: [], value: [], reject: [] },
  status: null,
};

function mocked(output: string) {
  return new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: "text", text: JSON.stringify(output) }],
      finishReason: { unified: "stop" },
      usage: { inputTokens: { total: 10 }, outputTokens: { total: 10 } },
      warnings: [],
    }),
  });
}

test("the AI SDK validates the structured response and the planner resolves known catalog targets", async () => {
  const model = mocked({ name: "Refresh", clarification: [], steps: [baseStep] });
  const plan = await draftPlan({ model, description, catalog });
  assert.deepEqual(plan.steps, [{ key: "Tab", focus: "#refresh", control: { name: ["Refresh"], role: ["button"] } }]);
  assert.doesNotMatch(JSON.stringify(model.doGenerateCalls), /#refresh/);
  assert.ok(plan.draft);
  assert.throws(() => approveDraft(plan, "Different QA instructions"), /does not match/);
  assert.equal(approveDraft(plan, description).draft, undefined);
});

test("an invented catalog target cannot become an executable test", async () => {
  const model = mocked({ name: "Refresh", clarification: [], steps: [{ ...baseStep, focusTarget: "unknown" }] });
  await assert.rejects(draftPlan({ model, description, catalog }), /unknown target/);
});

test("a case with an unresolved expectation becomes a clarification error", async () => {
  const model = mocked({ name: "Refresh", clarification: ["Which control should get focus?"], steps: [] });
  await assert.rejects(draftPlan({ model, description, catalog }), /Which control/);
});
