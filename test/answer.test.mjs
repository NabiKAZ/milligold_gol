import assert from "node:assert/strict";
import test from "node:test";
import { resolveLearnAnswer } from "../bot.mjs";

test("left and right are the only valid game answers", () => {
  const valid = new Set(["left", "right"]);
  assert.equal(valid.has("left"), true);
  assert.equal(valid.has("right"), true);
  assert.equal(valid.has("random"), false);
});

test("known answer memory takes precedence over vision prediction", () => {
  assert.deepEqual(
    resolveLearnAnswer("right", { answer: "left", confidence: 0.99 }),
    { answer: "right", source: "memory" }
  );
});

test("vision prediction is used regardless of its confidence", () => {
  assert.deepEqual(
    resolveLearnAnswer(null, { answer: "left", confidence: 0.01 }),
    { answer: "left", confidence: 0.01, source: "vision" }
  );
});

test("random answer remains the fallback when vision is unavailable", () => {
  assert.deepEqual(
    resolveLearnAnswer(null, null, () => 0.9),
    { answer: "right", source: "random" }
  );
});
