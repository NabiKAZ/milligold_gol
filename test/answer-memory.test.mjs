import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  AnswerMemory,
  hashVideoContent,
  nextTehranMidnightMs,
  videoContentFingerprint,
  writeJsonAtomic,
} from "../bot.mjs";

const execFileAsync = promisify(execFile);

test("finds an answer by video content when playback URLs differ", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "milligold-answer-"));
  const file = path.join(tempDir, "known-answers.json");
  const memory = new AnswerMemory(file);
  const firstVideoBytes = Buffer.from("same video bytes");
  const repeatedVideoBytes = Buffer.from("same video bytes");
  const fingerprint = videoContentFingerprint(firstVideoBytes);

  await memory.remember(fingerprint, "right", { currentStage: 1, bytes: firstVideoBytes.length });
  assert.equal(memory.find(videoContentFingerprint(repeatedVideoBytes)), "right");
  assert.equal(memory.find("not-a-content-hash"), null);

  fs.rmSync(tempDir, { recursive: true });
});

test("preserves answer memory updates made concurrently by separate processes", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "milligold-concurrent-"));
  const file = path.join(tempDir, "known-answers.json");
  const moduleUrl = new URL("../bot.mjs", import.meta.url).href;
  const workerScript = `
    import { AnswerMemory } from ${JSON.stringify(moduleUrl)};
    const [file, workerId] = process.argv.slice(1);
    const memory = new AnswerMemory(file);
    await Promise.all(Array.from({ length: 12 }, (_, index) => {
      const value = Number(workerId) * 12 + index;
      const fingerprint = "sha256:" + value.toString(16).padStart(64, "0");
      return memory.remember(fingerprint, value % 2 ? "left" : "right");
    }));
  `;

  try {
    await Promise.all([0, 1].map((workerId) =>
      execFileAsync(
        process.execPath,
        ["--input-type=module", "-e", workerScript, file, String(workerId)],
        { timeout: 30_000 }
      )
    ));
    assert.equal(Object.keys(new AnswerMemory(file).load().answers).length, 24);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("retries temporary rename permission errors when saving JSON", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "milligold-rename-"));
  const file = path.join(tempDir, "data.json");
  let attempts = 0;

  try {
    await writeJsonAtomic(file, { saved: true }, async (source, target) => {
      attempts++;
      if (attempts === 1) {
        const error = new Error("temporary file lock");
        error.code = "EPERM";
        throw error;
      }
      await fs.promises.rename(source, target);
    });
    assert.equal(attempts, 2);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { saved: true });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("gives up on persistent rename errors in under one second", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "milligold-rename-timeout-"));
  const file = path.join(tempDir, "data.json");
  const startedAt = Date.now();

  try {
    await assert.rejects(
      writeJsonAtomic(file, { saved: true }, async () => {
        const error = new Error("file remains locked");
        error.code = "EPERM";
        throw error;
      }),
      { code: "EPERM" }
    );
    assert.ok(Date.now() - startedAt < 1000);
    assert.deepEqual(fs.readdirSync(tempDir), []);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("hashes downloaded video bytes rather than the temporary URL", async () => {
  const originalFetch = globalThis.fetch;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "milligold-video-"));
  let temporaryVideoDirectory;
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

    const transient = await hashVideoContent(
      "https://millicampaign.arvanvod.ir/third.mp4?signature=third",
      tempDir,
      { saveToDisk: false }
    );
    temporaryVideoDirectory = transient.temporaryDirectory;
    assert.equal(transient.saved, false);
    assert.equal(fs.existsSync(transient.filePath), true);
    assert.equal(path.dirname(transient.filePath), transient.temporaryDirectory);
    assert.deepEqual(fs.readdirSync(tempDir), [`${first.fingerprint.slice(7)}.mp4`]);
  } finally {
    globalThis.fetch = originalFetch;
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (temporaryVideoDirectory) {
      fs.rmSync(temporaryVideoDirectory, { recursive: true, force: true });
    }
  }
});

test("calculates the next Tehran midnight for the daily watch countdown", () => {
  const now = Date.parse("2026-12-06T20:00:00.000Z");
  assert.equal(
    nextTehranMidnightMs(now),
    Date.parse("2026-12-06T20:30:00.000Z")
  );
});
