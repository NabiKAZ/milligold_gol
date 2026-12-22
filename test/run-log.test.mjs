import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runLog } from "../bot.mjs";

test("runLog writes all lines of a process run to a single file", () => {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "run-log-test-"));
  try {
    runLog("user1", "first line", "info", "user", logDir);
    runLog("user1", "second line", "warn", "user", logDir);
    runLog("user1", "third line", "error", "user", logDir);

    const files = fs.readdirSync(logDir).filter((name) => name.endsWith("__gol__run.log"));
    assert.equal(files.length, 1, "all lines of one process run must share a single file");

    const content = fs.readFileSync(path.join(logDir, files[0]), "utf8");
    const lines = content.trim().split("\n");
    assert.equal(lines.length, 3);
    assert.match(lines[0], /first line/);
    assert.match(lines[1], /second line/);
    assert.match(lines[2], /third line/);
  } finally {
    fs.rmSync(logDir, { recursive: true, force: true });
  }
});

test("runLog uses a separate file per log directory", () => {
  const logDirA = fs.mkdtempSync(path.join(os.tmpdir(), "run-log-test-a-"));
  const logDirB = fs.mkdtempSync(path.join(os.tmpdir(), "run-log-test-b-"));
  try {
    runLog("user1", "line in a", "info", "user", logDirA);
    runLog("user2", "line in b", "info", "user", logDirB);

    const filesA = fs.readdirSync(logDirA).filter((name) => name.endsWith("__gol__run.log"));
    const filesB = fs.readdirSync(logDirB).filter((name) => name.endsWith("__gol__run.log"));
    assert.equal(filesA.length, 1);
    assert.equal(filesB.length, 1);

    const contentA = fs.readFileSync(path.join(logDirA, filesA[0]), "utf8");
    const contentB = fs.readFileSync(path.join(logDirB, filesB[0]), "utf8");
    assert.match(contentA, /line in a/);
    assert.match(contentB, /line in b/);
    assert.doesNotMatch(contentA, /line in b/);
    assert.doesNotMatch(contentB, /line in a/);
  } finally {
    fs.rmSync(logDirA, { recursive: true, force: true });
    fs.rmSync(logDirB, { recursive: true, force: true });
  }
});
