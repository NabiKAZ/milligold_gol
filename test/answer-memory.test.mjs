import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AnswerMemory,
  hashVideoContent,
  nextTehranMidnightMs,
  videoContentFingerprint,
} from "../bot.mjs";

test("finds an answer by video content when playback URLs differ", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "milligold-answer-"));
  const file = path.join(tempDir, "known-answers.json");
  const memory = new AnswerMemory(file);
  const firstVideoBytes = Buffer.from("same video bytes");
  const repeatedVideoBytes = Buffer.from("same video bytes");
  const fingerprint = videoContentFingerprint(firstVideoBytes);

  memory.remember(fingerprint, "right", { currentStage: 1, bytes: firstVideoBytes.length });
  assert.equal(memory.find(videoContentFingerprint(repeatedVideoBytes)), "right");
  assert.equal(memory.find("not-a-content-hash"), null);

  fs.rmSync(tempDir, { recursive: true });
});

test("hashes downloaded video bytes rather than the temporary URL", async () => {
  const originalFetch = globalThis.fetch;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "milligold-video-"));
  globalThis.fetch = async () => {
    const response = new Response(Buffer.from("identical video content"));
    Object.defineProperty(response, "url", {
      value: "https://millicampaign.arvanvod.ir/video.mp4",
    });
    return response;
  };

  try {
    const first = await hashVideoContent(
      "https://millicampaign.arvanvod.ir/first.mp4?signature=first",
      tempDir
    );
    const repeated = await hashVideoContent(
      "https://millicampaign.arvanvod.ir/second.mp4?signature=second",
      tempDir
    );
    assert.equal(first.fingerprint, repeated.fingerprint);
    assert.equal(first.bytes, Buffer.byteLength("identical video content"));
    assert.equal(first.filePath, repeated.filePath);
    assert.deepEqual(
      fs.readFileSync(first.filePath),
      Buffer.from("identical video content")
    );
    assert.deepEqual(fs.readdirSync(tempDir), [`${first.fingerprint.slice(7)}.mp4`]);
  } finally {
    globalThis.fetch = originalFetch;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("calculates the next Tehran midnight for the daily watch countdown", () => {
  const now = Date.parse("2026-12-06T20:00:00.000Z");
  assert.equal(
    nextTehranMidnightMs(now),
    Date.parse("2026-12-06T20:30:00.000Z")
  );
});
