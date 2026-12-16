import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyStageLimit,
  resolveLearnAnswer,
  selectedUsers,
  shouldPauseAfterStage,
} from "../bot.mjs";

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

test("user selection accepts comma-separated exact and prefix wildcard names", () => {
  const users = [
    { name: "nabi" },
    { name: "naji" },
    { name: "baba" },
    { name: "other" },
  ];
  assert.deepEqual(
    selectedUsers({ user: "na*,ba*" }, users).map((user) => user.name),
    ["nabi", "naji", "baba"]
  );
  assert.deepEqual(
    selectedUsers({ user: "nabi,ba*" }, users).map((user) => user.name),
    ["nabi", "baba"]
  );
});

test("user selection reports unknown or unsupported wildcard patterns", () => {
  const users = [{ name: "nabi" }];
  assert.throws(() => selectedUsers({ user: "missing*" }, users), /Unknown user/);
  assert.throws(() => selectedUsers({ user: "na*bi" }, users), /only a trailing \*/);
});

test("stage limit is disabled when omitted and stops after the target stage", () => {
  assert.equal(classifyStageLimit(40, 0), "disabled");
  assert.equal(classifyStageLimit(40, 41), "continue");
  assert.equal(classifyStageLimit(41, 41), "target");
  assert.equal(classifyStageLimit(42, 41), "passed");
  assert.equal(classifyStageLimit(undefined, 41), "unknown");
});

test("stage limit is checked after submitting the fetched video's answer", () => {
  assert.equal(shouldPauseAfterStage(40, 41, 41), true);
  assert.equal(shouldPauseAfterStage(41, 41, 41), true);
  assert.equal(shouldPauseAfterStage(42, 42, 41), true);
  assert.equal(shouldPauseAfterStage(40, 40, 41), false);
  assert.equal(shouldPauseAfterStage(42, 42, 0), false);
});
