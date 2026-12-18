import assert from "node:assert/strict";
import test from "node:test";
import { CONFIG } from "../config.mjs";
import {
  classifyStageLimit,
  maskAccountName,
  maskMobileNumber,
  parseArgs,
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

test("stage delay options default from config and accept a valid custom range", () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.stageDelayMinMs, CONFIG.STAGE_DELAY_MIN_MS);
  assert.equal(defaults.stageDelayMaxMs, CONFIG.STAGE_DELAY_MAX_MS);

  const custom = parseArgs(["--stage-delay-min-ms", "0", "--stage-delay-max-ms", "250"]);
  assert.equal(custom.stageDelayMinMs, 0);
  assert.equal(custom.stageDelayMaxMs, 250);
});

test("stage delay options reject invalid ranges", () => {
  assert.throws(
    () => parseArgs(["--stage-delay-min-ms", "300", "--stage-delay-max-ms", "200"]),
    /must not exceed/
  );
  assert.throws(() => parseArgs(["--stage-delay-min-ms", "-1"]), /must be an integer/);
});

test("status masking keeps two account characters and three mobile digits visible", () => {
  assert.equal(maskAccountName("husein"), "hu***n");
  assert.equal(maskAccountName("abcd"), "ab*d");
  assert.equal(maskAccountName("abc"), "abc");
  assert.equal(maskAccountName("ab"), "ab");
  assert.equal(maskMobileNumber("09123456789"), "091********");
  assert.equal(maskMobileNumber("+98 (912) 345-6789"), "989*********");
  assert.equal(maskMobileNumber("123"), "123");
});

test("status masking is an explicit CLI option", () => {
  assert.equal(parseArgs([]).mask, false);
  assert.equal(parseArgs(["--mask"]).mask, true);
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
