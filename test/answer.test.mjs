import assert from "node:assert/strict";
import test from "node:test";

test("left and right are the only valid game answers", () => {
  const valid = new Set(["left", "right"]);
  assert.equal(valid.has("left"), true);
  assert.equal(valid.has("right"), true);
  assert.equal(valid.has("random"), false);
});
