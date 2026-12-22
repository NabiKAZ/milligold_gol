#!/usr/bin/env node
// MilliGold Gol Ya Pooch game bot.
// Automates gameplay, learns answers from server results, and stores video fingerprints.
// Game: https://millicampaign.com/games/gol
// Project: https://github.com/NabiKAZ/milligold_gol
// Author: x.com/NabiKAZ
// Channel: t.me/BotSorati

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { clearLine, cursorTo } from "node:readline";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import chalk from "chalk";
import yargs from "yargs";
import Table from "cli-table3";
import lockfile from "proper-lockfile";
import { USERS } from "./users.mjs";
import { CONFIG } from "./config.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const API_BASE = CONFIG.API_BASE;
const STATS_FILE = path.join(__dirname, CONFIG.STATS_FILE || "stats.json");
const LOG_DIR = path.join(__dirname, CONFIG.LOG_DIR || "logs");
const RUN_LOG_DIR = path.join(__dirname, CONFIG.RUN_LOG_DIR || "logs-run");
const ANSWERS_FILE = path.join(__dirname, CONFIG.ANSWERS_FILE || "known-answers.json");
const VIDEO_DIR = path.join(__dirname, CONFIG.VIDEO_DIR || "videos");
const VISION_MODEL = path.join(__dirname, "ml", "models", "hand-side.pt");
const dailyClaimAttempts = new Map();
const FILE_LOCK_OPTIONS = {
  realpath: false,
  stale: 30_000,
  update: 10_000,
  retries: { retries: 10, minTimeout: 10, maxTimeout: 50, factor: 1.2 },
};
const fileLockQueues = new Map();
let shutdownRequested = false;
let activeHand = false;
const currentRunLogFiles = new Map();
const shutdownWaiters = new Set();
const LEVEL_STYLE = {
  info: chalk.bold.cyan("[INFO] "),
  success: chalk.bold.green("[OK]   "),
  warn: chalk.bold.yellow("[WARN] "),
  error: chalk.bold.red("[ERROR]"),
};
const LOG_TIME_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Tehran",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function videoContentFingerprint(content) {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

function formatBytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function createDownloadProgress(totalBytes) {
  const knownTotal = Number.isFinite(totalBytes) && totalBytes > 0;
  const width = 20;
  const startedAt = performance.now();
  let lastMark = -1;
  let finished = false;

  function render(bytes, final = false) {
    if (finished) return;
    if (!knownTotal && bytes < 1024 * 1024) {
      if (final) finished = true;
      return;
    }
    const mark = knownTotal
      ? Math.floor(Math.min(bytes / totalBytes, 1) * 10)
      : Math.floor(bytes / (10 * 1024 * 1024));
    if (!final && mark === lastMark) return;
    lastMark = mark;

    if (knownTotal) {
      const percent = Math.min(100, Math.floor((bytes / totalBytes) * 100));
      const filled = Math.round((percent / 100) * width);
      const bar = `${"=".repeat(filled)}${" ".repeat(width - filled)}`;
      const speed = bytes / (1024 * 1024) / Math.max((performance.now() - startedAt) / 1000, 0.001);
      const text = `video [${bar}] ${percent}% (${formatBytes(bytes)}/${formatBytes(totalBytes)}) ${speed.toFixed(2)} MiB/s`;
      if (process.stdout.isTTY) {
        process.stdout.write(`\r${chalk.cyan(text)}`);
      } else {
        console.log(text);
      }
    } else {
      const speed = bytes / (1024 * 1024) / Math.max((performance.now() - startedAt) / 1000, 0.001);
      const text = `video downloaded: ${formatBytes(bytes)} (${speed.toFixed(2)} MiB/s)`;
      if (process.stdout.isTTY) {
        process.stdout.write(`\r${chalk.cyan(text)}`);
      } else {
        console.log(text);
      }
    }

    if (final) {
      finished = true;
      if (process.stdout.isTTY) process.stdout.write("\n");
    }
  }

  return {
    update: (bytes) => render(bytes),
    finish: (bytes) => render(bytes, true),
  };
}

export async function hashVideoContent(videoUrl, outputDir = VIDEO_DIR, options = {}) {
  const saveToDisk = options.saveToDisk !== false;
  const url = new URL(videoUrl);
  if (
    url.protocol !== "https:" ||
    !(url.hostname === "arvanvod.ir" || url.hostname.endsWith(".arvanvod.ir"))
  ) {
    throw new Error("video URL is not on the expected HTTPS Arvan domain");
  }

  const response = await fetch(url, {
    signal: AbortSignal.timeout(CONFIG.VIDEO_HASH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`video download failed: HTTP ${response.status}`);
  const finalUrl = new URL(response.url);
  if (
    finalUrl.protocol !== "https:" ||
    !(finalUrl.hostname === "arvanvod.ir" || finalUrl.hostname.endsWith(".arvanvod.ir"))
  ) {
    throw new Error("video redirected outside the expected HTTPS Arvan domain");
  }
  if (!response.body) throw new Error("video response has no body");

  const maxBytes = CONFIG.VIDEO_HASH_MAX_BYTES;
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body.cancel();
    throw new Error(`video exceeds the ${maxBytes}-byte hashing limit`);
  }

  const hash = createHash("sha256");
  let bytes = 0;
  const progress = createDownloadProgress(contentLength);
  const workingDir = saveToDisk
    ? outputDir
    : await fs.promises.mkdtemp(path.join(os.tmpdir(), "milligold-video-"));
  await fs.promises.mkdir(workingDir, { recursive: true });
  const tempPath = path.join(workingDir, `.${randomUUID()}.part`);
  let fileHandle;
  let tempExists = false;
  let keepTemporaryDirectory = false;
  try {
    fileHandle = await fs.promises.open(tempPath, "wx");
    tempExists = true;
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) {
        throw new Error(`video exceeds the ${maxBytes}-byte hashing limit`);
      }
      hash.update(chunk);
      await fileHandle.writeFile(chunk);
      progress.update(bytes);
    }
    progress.finish(bytes);
    if (bytes === 0) throw new Error("video response is empty");

    const digest = hash.digest("hex");
    const fingerprint = `sha256:${digest}`;
    const filePath = path.join(workingDir, `${digest}.mp4`);
    await fileHandle.sync();
    await fileHandle.close();
    fileHandle = null;

    if (saveToDisk) {
      try {
        await fs.promises.link(tempPath, filePath);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      await fs.promises.unlink(tempPath);
    } else {
      await fs.promises.rename(tempPath, filePath);
      keepTemporaryDirectory = true;
    }
    tempExists = false;
    return {
      fingerprint,
      bytes,
      filePath,
      saved: saveToDisk,
      temporaryDirectory: saveToDisk ? null : workingDir,
    };
  } finally {
    progress.finish(bytes);
    if (fileHandle) await fileHandle.close();
    if (tempExists) {
      try {
        await fs.promises.unlink(tempPath);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    if (!saveToDisk && !keepTemporaryDirectory) {
      await fs.promises.rm(workingDir, { recursive: true, force: true });
    }
  }
}

function predictPlayerHand(videoPath) {
  if (!fs.existsSync(VISION_MODEL)) return null;

  const localPython = path.join(__dirname, ".venv-vision", "Scripts", "python.exe");
  let python = process.env.MILLIGOLD_PYTHON;
  if (!python && process.platform === "win32") {
    python = fs.existsSync(localPython) ? localPython : "py";
  } else if (!python) {
    python = "python3";
  }
  const isWindowsLauncher = process.platform === "win32" && python === "py";
  const args = isWindowsLauncher
    ? ["-3.12", path.join(__dirname, "ml", "predict.py"), videoPath]
    : [path.join(__dirname, "ml", "predict.py"), videoPath];
  try {
    const output = execFileSync(python, args, {
      cwd: __dirname,
      encoding: "utf8",
      timeout: CONFIG.VIDEO_HASH_TIMEOUT_MS,
      windowsHide: true,
    });
    const prediction = JSON.parse(output);
    if (
      !["left", "right"].includes(prediction.answer) ||
      !Number.isFinite(prediction.confidence)
    ) {
      throw new Error("vision model returned an invalid prediction");
    }
    return prediction;
  } catch (error) {
    const detail = String(error.stderr || error.message || error).trim().split(/\r?\n/).slice(-1)[0];
    throw new Error(`vision inference failed: ${detail}`);
  }
}

export function resolveLearnAnswer(memoryAnswer, visionPrediction, random = Math.random) {
  if (memoryAnswer === "left" || memoryAnswer === "right") {
    return { answer: memoryAnswer, source: "memory" };
  }
  if (
    visionPrediction &&
    ["left", "right"].includes(visionPrediction.answer) &&
    Number.isFinite(visionPrediction.confidence)
  ) {
    return {
      answer: visionPrediction.answer,
      confidence: visionPrediction.confidence,
      source: "vision",
    };
  }
  return { answer: random() < 0.5 ? "left" : "right", source: "random" };
}

export function classifyStageLimit(currentStage, stopAtStage) {
  if (!Number.isSafeInteger(stopAtStage) || stopAtStage <= 0) return "disabled";
  const stage = Number(currentStage);
  if (!Number.isSafeInteger(stage) || stage < 0) return "unknown";
  if (stage > stopAtStage) return "passed";
  if (stage === stopAtStage) return "target";
  return "continue";
}

export function shouldPauseAfterStage(currentStage, stageAfterAnswer, stopAtStage) {
  const states = [
    classifyStageLimit(currentStage, stopAtStage),
    classifyStageLimit(stageAfterAnswer, stopAtStage),
  ];
  return states.includes("target") || states.includes("passed");
}

async function withFileLock(file, operation) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const key = path.resolve(file);
  const previous = fileLockQueues.get(key) || Promise.resolve();
  let releaseQueue;
  const queued = new Promise((resolve) => {
    releaseQueue = resolve;
  });
  const queueTail = previous.then(() => queued);
  fileLockQueues.set(key, queueTail);
  await previous;
  try {
    const release = await lockfile.lock(file, FILE_LOCK_OPTIONS);
    try {
      return await operation();
    } finally {
      await release();
    }
  } finally {
    releaseQueue();
    if (fileLockQueues.get(key) === queueTail) fileLockQueues.delete(key);
  }
}

export async function writeJsonAtomic(file, value, renameFile = fs.promises.rename) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tempFile = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  try {
    await fs.promises.writeFile(tempFile, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
    const retryableCodes = new Set(["EACCES", "EBUSY", "EPERM"]);
    const deadline = Date.now() + 700;
    let delay = 100;
    while (true) {
      try {
        await renameFile(tempFile, file);
        break;
      } catch (error) {
        if (!retryableCodes.has(error.code) || Date.now() >= deadline) throw error;
        await sleep(Math.min(delay, deadline - Date.now()));
        delay = Math.min(delay * 2, 250);
      }
    }
  } finally {
    try {
      await fs.promises.unlink(tempFile);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

export class AnswerMemory {
  constructor(file) {
    this.file = file;
  }

  load() {
    try {
      const value = JSON.parse(fs.readFileSync(this.file, "utf8"));
      if (value?.version === 2 && value.answers && typeof value.answers === "object") {
        return value;
      }
      if (value?.version === 1 && value.answers && typeof value.answers === "object") {
        return { version: 2, answers: {}, updatedAt: null, legacyUrlEntriesIgnored: true };
      }
      throw new Error(`invalid answer memory file: ${this.file}`);
    } catch (error) {
      if (error.code === "ENOENT") return { version: 2, answers: {}, updatedAt: null };
      throw error;
    }
  }

  find(fingerprint) {
    if (!/^sha256:[a-f0-9]{64}$/.test(fingerprint)) return null;
    const memory = this.load();
    const found = memory.answers[fingerprint];
    return found && (found.answer === "left" || found.answer === "right") ? found.answer : null;
  }

  async remember(fingerprint, answer, metadata = {}) {
    if (!/^sha256:[a-f0-9]{64}$/.test(fingerprint) || !["left", "right"].includes(answer)) {
      return false;
    }
    return withFileLock(this.file, async () => {
      const memory = this.load();
      const previous = memory.answers[fingerprint];
      const conflicts = previous?.answer && previous.answer !== answer;
      memory.answers[fingerprint] = {
        answer,
        bytes: metadata.bytes ?? null,
        currentStage: metadata.currentStage ?? null,
        correctCount: Number(previous?.correctCount || 0) + 1,
        conflictCount: Number(previous?.conflictCount || 0) + (conflicts ? 1 : 0),
        firstSeenAt: previous?.firstSeenAt || new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
      };
      memory.updatedAt = new Date().toISOString();
      memory.version = 2;
      delete memory.legacyUrlEntriesIgnored;
      await writeJsonAtomic(this.file, memory);
      return true;
    });
  }
}

const answerMemory = new AnswerMemory(ANSWERS_FILE);

export function parseArgs(argv) {
  return yargs(argv)
    .scriptName("bot")
    .usage("$0 [options]\n\nAutomate MilliCampaign Gol Ya Pooch using configured accounts.")
    .parserConfiguration({ "short-option-groups": false })
    .option("user", { alias: "u", type: "string", describe: "User name(s), comma-separated; trailing * matches a name prefix" })
    .option("list-users", { alias: "lu", type: "boolean", default: false, describe: "List configured users" })
    .option("check", { alias: "ck", type: "boolean", default: false, describe: "Check account state only" })
    .option("stats", { alias: "st", type: "boolean", default: false, describe: "Print saved statistics" })
    .option("status", { alias: "s", type: "boolean", default: false, describe: "Print account state and local statistics" })
    .option("mask", {
      type: "boolean",
      default: false,
      describe: "Mask account names and mobile numbers in the status table",
    })
    .option("claim-daily", { type: "boolean", default: true, describe: "Automatically claim daily tickets (default)" })
    .option("dry-run", { alias: "dr", type: "boolean", default: false, describe: "Get a video but do not submit an answer" })
    .option("no-save-videos", {
      alias: "nv",
      type: "boolean",
      default: false,
      describe: "Remove downloaded video after analysis instead of keeping it in videos/",
    })
    .option("answer", {
      choices: ["learn", "left", "right", "random", "alternate"],
      default: "learn",
      describe: "Answer strategy",
    })
    .option("max-stages", { type: "number", default: 0, describe: "Maximum stages to play (0 = unlimited)" })
    .option("stage", {
      alias: "S",
      type: "number",
      default: 0,
      describe: "Stop each account for today after completing this stage (0 = disabled)",
    })
    .option("round-gap", {
      type: "number",
      default: CONFIG.ROUND_GAP_SECONDS,
      describe: "Countdown seconds between completed rounds",
    })
    .option("turn-gap", {
      type: "number",
      default: CONFIG.TURN_GAP_SECONDS,
      describe: "Delay seconds between turns in the same round",
    })
    .option("stage-delay-min-ms", {
      type: "number",
      default: CONFIG.STAGE_DELAY_MIN_MS,
      describe: "Minimum delay in milliseconds before submitting an answer",
    })
    .option("stage-delay-max-ms", {
      type: "number",
      default: CONFIG.STAGE_DELAY_MAX_MS,
      describe: "Maximum delay in milliseconds before submitting an answer",
    })
    .option("watch", { alias: "w", type: "boolean", default: true, describe: "Keep polling (default)" })
    .option("verbose", { alias: "v", type: "boolean", default: false, describe: "Save detailed API logs" })
    .check((args) => {
      if (!Number.isSafeInteger(args.maxStages) || args.maxStages < 0) {
        throw new Error("--max-stages must be a non-negative integer.");
      }
      if (!Number.isSafeInteger(args.stage) || args.stage < 0) {
        throw new Error("--stage must be a non-negative integer.");
      }
      if (!Number.isSafeInteger(args.roundGap) || args.roundGap < 0 || args.roundGap > 3600) {
        throw new Error("--round-gap must be an integer from 0 to 3600.");
      }
      if (!Number.isSafeInteger(args.turnGap) || args.turnGap < 0 || args.turnGap > 3600) {
        throw new Error("--turn-gap must be an integer from 0 to 3600.");
      }
      if (!Number.isSafeInteger(args.stageDelayMinMs) || args.stageDelayMinMs < 0 || args.stageDelayMinMs > 3_600_000) {
        throw new Error("--stage-delay-min-ms must be an integer from 0 to 3600000.");
      }
      if (!Number.isSafeInteger(args.stageDelayMaxMs) || args.stageDelayMaxMs < 0 || args.stageDelayMaxMs > 3_600_000) {
        throw new Error("--stage-delay-max-ms must be an integer from 0 to 3600000.");
      }
      if (args.stageDelayMinMs > args.stageDelayMaxMs) {
        throw new Error("--stage-delay-min-ms must not exceed --stage-delay-max-ms.");
      }
      return true;
    })
    .strict()
    .exitProcess(false)
    .fail((message, error) => {
      throw error || new Error(message);
    })
    .help()
    .alias("help", "h")
    .version("1.0.0")
    .alias("version", "V")
    .parseSync();
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function timestamp() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function nextTehranMidnightMs(nowMs = Date.now()) {
  const now = new Date(nowMs);
  const parts = Object.fromEntries(
    LOG_TIME_FORMATTER.formatToParts(now).map(({ type, value }) => [type, value])
  );
  const currentSecond = Math.floor(nowMs / 1000) * 1000;
  const localAsUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
  const tehranOffset = localAsUtc - currentSecond;
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + 1) - tehranOffset;
}

function formatCountdown(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const clock = [hours, minutes, seconds].map((n) => String(n).padStart(2, "0")).join(":");
  return days ? `${days}d ${clock}` : clock;
}

function clock() {
  return new Date().toISOString();
}

function formatLogTimestamp(date = new Date()) {
  const parts = Object.fromEntries(
    LOG_TIME_FORMATTER.formatToParts(date).map(({ type, value }) => [type, value])
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

function logFileTimestamp(date = new Date()) {
  return formatLogTimestamp(date).replace(/[ :.]/g, "-");
}

function stripAnsi(value) {
  return String(value).replace(/\u001B\[[0-9;]*m/g, "");
}

export function runLog(userName, message, level = "info", scope = "user", logDir = RUN_LOG_DIR) {
  ensureDir(logDir);
  if (!currentRunLogFiles.has(logDir)) {
    currentRunLogFiles.set(logDir, path.join(logDir, `${logFileTimestamp()}__gol__run.log`));
  }
  const tag = scope === "watch"
    ? chalk.bold.magenta("[WATCH]")
    : scope === "system"
      ? chalk.bold.magenta("[SYSTEM]")
      : chalk.bold.cyan(`[${userName}]`);
  const line = `${chalk.gray(formatLogTimestamp())} ${LEVEL_STYLE[level] || LEVEL_STYLE.info} ${tag} ${message}`;
  fs.appendFileSync(currentRunLogFiles.get(logDir), `${stripAnsi(line)}\n`, "utf8");
  console.log(line);
}

function printBanner() {
  const gold = chalk.hex("#F6C453");
  const width = 50;
  const row = (content) => {
    const padding = " ".repeat(Math.max(1, width - stripAnsi(content).length));
    return `  ${gold("│")} ${content}${padding}${gold("│")}`;
  };
  console.log([
    gold(`  ╭${"─".repeat(width + 1)}╮`),
    row(chalk.bold.hex("#FFD166")("✦  روبات بازی گل یا پوچ میلی گلد  ✦")),
    row(`${chalk.gray("سازنده:")} ${chalk.hex("#55DDE0")("x.com/NabiKAZ")}`),
    row(`${chalk.gray("کانال:")} ${chalk.hex("#C084FC")("t.me/BotSorati")}`),
    row(chalk.gray("github.com/NabiKAZ/milligold_gol")),
    gold(`  ╰${"─".repeat(width + 1)}╯`),
    "",
  ].join("\n"));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForShutdownOrTimeout(milliseconds) {
  if (shutdownRequested) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer;
    const finish = (interrupted) => {
      clearTimeout(timer);
      shutdownWaiters.delete(onShutdown);
      resolve(interrupted);
    };
    const onShutdown = () => finish(true);
    timer = setTimeout(() => finish(false), milliseconds);
    shutdownWaiters.add(onShutdown);
  });
}

async function discardTemporaryVideo(directory, userName) {
  if (!directory) return;
  try {
    await fs.promises.rm(directory, { recursive: true });
  } catch (error) {
    if (error.code !== "ENOENT") {
      runLog(userName, `temporary video cleanup failed: ${error.message}`, "warn");
    }
  }
}

function requestGracefulShutdown() {
  if (shutdownRequested) return;
  shutdownRequested = true;
  process.exitCode = 130;
  for (const wake of [...shutdownWaiters]) wake();
  try {
    runLog(
      null,
      activeHand
        ? "Ctrl+C received after the game-start request; finishing this hand before exit."
        : "Ctrl+C received before starting a hand; exiting safely.",
      "warn",
      "system"
    );
  } catch (error) {
    console.error(`Could not write shutdown log: ${error.message}`);
  }
}

async function countdown(userName, seconds, message) {
  const header = `${chalk.gray(formatLogTimestamp())} ${LEVEL_STYLE.info} ${chalk.cyan(`[${userName}]`)} `;
  for (let remaining = seconds; remaining > 0; remaining--) {
    if (shutdownRequested) break;
    const line = `${header}${chalk.yellow(`⏳ ${message}: ${remaining} ثانیه`)}`;
    if (process.stdout.isTTY) {
      cursorTo(process.stdout, 0);
      clearLine(process.stdout, 0);
      process.stdout.write(line);
    } else {
      console.log(line);
    }
    if (await waitForShutdownOrTimeout(1000)) break;
  }
  if (process.stdout.isTTY) {
    cursorTo(process.stdout, 0);
    clearLine(process.stdout, 0);
  }
  if (!shutdownRequested) runLog(userName, `${message}؛ مکث تمام شد.`, "success");
}

async function turnCountdown(userName, seconds) {
  await countdown(userName, seconds, "زمان تا دور بعد");
}

async function roundCountdown(userName, seconds) {
  await countdown(userName, seconds, "زمان تا شروع راند بعد");
}

async function watchCountdown(targetMs, message, nonTtyIntervalMs = 60_000) {
  const header = `${chalk.gray(formatLogTimestamp())} ${LEVEL_STYLE.info} ${chalk.magenta("[WATCH]")} `;
  while (true) {
    if (shutdownRequested) break;
    const remaining = targetMs - Date.now();
    if (remaining <= 0) break;
    const line = `${header}${chalk.yellow(`⏳ ${message}: ${formatCountdown(remaining)}`)}`;
    if (process.stdout.isTTY) {
      cursorTo(process.stdout, 0);
      clearLine(process.stdout, 0);
      process.stdout.write(line);
      if (await waitForShutdownOrTimeout(Math.min(remaining, 1000))) break;
    } else {
      runLog(null, `⏳ ${message}: ${formatCountdown(remaining)}`, "info", "watch");
      if (await waitForShutdownOrTimeout(Math.min(remaining, nonTtyIntervalMs))) break;
    }
  }
  if (process.stdout.isTTY) {
    cursorTo(process.stdout, 0);
    clearLine(process.stdout, 0);
  }
  if (!shutdownRequested) runLog(null, "نوبت بعدی فرا رسیده است.", "success", "watch");
}

function randomBetween(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function loadStats() {
  return readJson(STATS_FILE, { version: 1, users: {} });
}

async function updateStats(userName, patch) {
  await withFileLock(STATS_FILE, async () => {
    const stats = loadStats();
    const user = stats.users[userName] ||= { runs: 0, wins: 0, losses: 0, stages: 0, bestStage: 0, days: {} };
    user.runs += patch.runDelta || 0;
    user.wins += patch.winDelta || 0;
    user.losses += patch.lossDelta || 0;
    user.stages += patch.stageDelta || 0;
    user.bestStage = Math.max(user.bestStage || 0, patch.bestStage || 0);
    const day = user.days[timestamp()] ||= { runs: 0, wins: 0, losses: 0, stages: 0 };
    day.runs += patch.runDelta || 0;
    day.wins += patch.winDelta || 0;
    day.losses += patch.lossDelta || 0;
    day.stages += patch.stageDelta || 0;
    await writeJsonAtomic(STATS_FILE, stats);
  });
}

function markDailyStageStop(userName, dailyStageStops) {
  dailyStageStops.set(userName, timestamp());
}

function maskCookieHeader(header) {
  return String(header || "").replace(/(jwt_token=)[^;\s]+/gi, "$1***");
}

async function apiPost(user, endpoint, body = null, verbose = false) {
  const url = `${API_BASE}/${endpoint}`;
  const init = {
    method: "POST",
    headers: {
      "Accept": "application/json, text/javascript, */*; q=0.01",
      "Accept-Language": "fa-IR,fa;q=0.9,en-US;q=0.8",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      "Origin": "https://millicampaign.com",
      "Referer": CONFIG.GAME_URL,
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
    },
  };
  const token = String(user.token ?? "")
    .trim()
    .replace(/^Bearer\s+/i, "");
  if (token) {
    if (/\s/.test(token)) {
      throw new Error(`Invalid token for user "${user.name}"; token must not contain whitespace`);
    }
    init.headers.Authorization = `Bearer ${token}`;
  } else if (user.cookie) {
    init.headers.Cookie = user.cookie;
  } else {
    throw new Error(`Missing token for user "${user.name}"; set token: "<token>" in users.mjs`);
  }
  if (body) init.body = new URLSearchParams(body).toString();

  const response = await fetch(url, init);
  const text = await response.text();
  if (response.status === 401) {
    throw new Error(
      `HTTP 401 from ${endpoint}: the saved token for "${user.name}" was rejected; replace it in users.mjs with a fresh token`
    );
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON from ${endpoint}: HTTP ${response.status}`);
  }

  if (verbose) {
    ensureDir(LOG_DIR);
    const safeName = String(user.name).replace(/[^a-z0-9_-]/gi, "_");
    const file = path.join(LOG_DIR, `${logFileTimestamp()}__${safeName}__POST__${endpoint}.log`);
    fs.writeFileSync(file, JSON.stringify({
      timestamp: clock(),
      url,
      requestHeaders: { Cookie: maskCookieHeader(user.cookie), "X-Requested-With": "XMLHttpRequest" },
      body,
      status: response.status,
      response: json,
    }, null, 2), "utf8");
  }
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${endpoint}`);
  return json;
}

async function checkToken(user, verbose) {
  const json = await apiPost(user, "gypp-check-token", null, verbose);
  if (!json.success) throw new Error(json.data || "check-token failed");
  return json.data;
}

async function getLeaderboardRank(user, verbose) {
  const json = await apiPost(user, "gypp-get-leaderboard", null, verbose);
  if (!json.success) throw new Error(json.data || "leaderboard request failed");
  const rank = json.data?.user_rank;
  if (!Number.isFinite(rank)) throw new Error("leaderboard response has no valid user_rank");
  return rank;
}

export function selectedUsers(args, configuredUsers = USERS) {
  if (!args.user) return configuredUsers;
  const names = args.user.split(",").map((s) => s.trim()).filter(Boolean);
  if (names.includes("all")) return configuredUsers;
  const invalidPatterns = names.filter((name) => name.includes("*") && !/^[^*]+\*$/.test(name));
  if (invalidPatterns.length) {
    throw new Error(`Invalid user pattern(s): ${invalidPatterns.join(", ")} (only a trailing * is supported)`);
  }
  const matches = (user, name) =>
    name.endsWith("*") ? user.name.startsWith(name.slice(0, -1)) : user.name === name;
  const found = configuredUsers.filter((user) => names.some((name) => matches(user, name)));
  const missing = names.filter((name) => !configuredUsers.some((user) => matches(user, name)));
  if (missing.length) throw new Error(`Unknown user(s): ${missing.join(", ")}`);
  if (!found.length) throw new Error("No users selected");
  return found;
}

export function maskAccountName(name) {
  const characters = Array.from(String(name));
  return characters.length <= 2
    ? characters.join("")
    : `${characters.slice(0, 2).join("")}${"*".repeat(Math.max(0, characters.length - 3))}${characters.at(-1)}`;
}

export function maskMobileNumber(mobile) {
  const digits = String(mobile).replace(/\D/g, "");
  return digits.length <= 3 ? digits : `${digits.slice(0, 3)}${"*".repeat(digits.length - 3)}`;
}

function printUsers() {
  runLog(null, "──── users.mjs ────", "info", "system");
  if (!USERS.length) {
    runLog(null, "No users configured. Copy users.example.mjs to users.mjs.", "warn", "system");
    return;
  }
  USERS.forEach((user, index) => {
    runLog(null, `${String(index + 1).padEnd(3)} ${chalk.bold(user.name)} [configured]`, "info", "system");
  });
}

function printStats(name, showHeading = true) {
  const stats = loadStats();
  if (showHeading) {
    console.log(chalk.bold.cyan(`──── statistics${name ? `: ${name}` : ""} ────`));
  }
  if (name) {
    console.log(chalk.gray(JSON.stringify(stats.users[name] || null, null, 2)));
  } else {
    console.log(chalk.gray(JSON.stringify(stats, null, 2)));
  }
}

async function playUser(user, args) {
  let state = await checkToken(user, args.verbose);
  if (shutdownRequested) return { stopped: false, remaining: state.remaining_chance, interrupted: true };
  runLog(
    user.name,
    `${chalk.gray("state:")} ${chalk.gray("remaining_chance=")}${chalk.bold.yellow(state.remaining_chance)} ${chalk.gray("score=")}${chalk.bold.green(state.score)}`
  );

  const claimKey = `${user.name}:${timestamp()}`;
  if (args.claimDaily && !args.check && !dailyClaimAttempts.has(claimKey)) {
    try {
      const claimed = await apiPost(user, "gypp-get-mission-chance", { mission_type: "daily-chance" }, args.verbose);
      dailyClaimAttempts.set(claimKey, true);
      runLog(
        user.name,
        claimed.success ? "daily tickets claimed" : `daily ticket unavailable: ${claimed.data}`,
        claimed.success ? "success" : "warn"
      );
    } catch (error) {
      runLog(user.name, `daily ticket claim failed: ${error.message}`, "error");
    }
    if (shutdownRequested) return { stopped: false, remaining: state.remaining_chance, interrupted: true };
    state = await checkToken(user, args.verbose);
  }

  if (args.check) return { stopped: false, remaining: state.remaining_chance };

  let stagesPlayed = 0;
  let roundsCompleted = 0;
  let alternate = false;
  let consecutiveErrors = 0;

  while (true) {
    if (shutdownRequested) return { stopped: false, remaining: state.remaining_chance, interrupted: true };
    if (args.maxStages > 0 && stagesPlayed >= args.maxStages) break;
    state = await checkToken(user, args.verbose);
    if (shutdownRequested) return { stopped: false, remaining: state.remaining_chance, interrupted: true };
    if (state.remaining_chance <= 0) {
      runLog(user.name, "no remaining chances", "warn");
      break;
    }

    let videoJson;
    activeHand = true;
    try {
      videoJson = await apiPost(user, "gypp-get-video", null, args.verbose);
    } catch (error) {
      activeHand = false;
      if (shutdownRequested) {
        runLog(user.name, `could not receive the current hand before exit: ${error.message}`, "warn");
        return { stopped: false, remaining: state.remaining_chance, interrupted: true };
      }
      consecutiveErrors++;
      runLog(user.name, `get-video error ${consecutiveErrors}/${CONFIG.MAX_CONSECUTIVE_ERRORS}: ${error.message}`, "error");
      if (consecutiveErrors >= CONFIG.MAX_CONSECUTIVE_ERRORS) return { stopped: true, remaining: state.remaining_chance };
      if (await waitForShutdownOrTimeout(CONFIG.ERROR_COOLDOWN_MS)) {
        return { stopped: false, remaining: state.remaining_chance, interrupted: true };
      }
      continue;
    }

    if (!videoJson.success) {
      activeHand = false;
      runLog(user.name, `cannot start stage: ${videoJson.data}`, "warn");
      if (shutdownRequested) return { stopped: false, remaining: state.remaining_chance, interrupted: true };
      break;
    }

    const video = videoJson.data;
    const stage = Number(video.current_stage);
    const stageLimitState = classifyStageLimit(video.current_stage, args.stage);
    runLog(
      user.name,
      `${chalk.gray("stage=")}${chalk.bold.cyan(video.current_stage)} ${chalk.gray("chance=")}${chalk.bold.yellow(video.remaining_chance)}\n  ${chalk.gray("video=")}${chalk.blue(video.video)}`
    );

    if (stageLimitState === "passed") {
      runLog(user.name, `stage ${stage} is beyond --stage ${args.stage}; finishing this video before pausing`, "warn");
    } else if (stageLimitState === "unknown" && args.stage > 0) {
      runLog(user.name, "cannot verify stage before playing; will finish this video and check the answer result", "warn");
    }

    let fingerprint = null;
    let videoBytes = null;
    let videoFilePath = null;
    let temporaryVideoDirectory = null;
    try {
      const identity = await hashVideoContent(video.video, VIDEO_DIR, {
        saveToDisk: !args.noSaveVideos,
      });
      fingerprint = identity.fingerprint;
      videoBytes = identity.bytes;
      videoFilePath = identity.filePath;
      temporaryVideoDirectory = identity.temporaryDirectory;
      runLog(
        user.name,
        identity.saved
          ? `video saved: ${path.relative(__dirname, identity.filePath)}`
          : "video downloaded temporarily; it will be removed after analysis",
        "success"
      );
    } catch (error) {
      runLog(user.name, `video identity unavailable; stored answers will not be used for this video: ${error.message}`, "warn");
    }

    if (args.dryRun) {
      await discardTemporaryVideo(temporaryVideoDirectory, user.name);
      activeHand = false;
      runLog(user.name, "dry run: answer not submitted");
      if (shutdownRequested) return { stopped: false, remaining: state.remaining_chance, interrupted: true };
      break;
    }

    let answer;
    if (args.answer === "learn") {
      let memoryAnswer = null;
      if (fingerprint) {
        try {
          memoryAnswer = answerMemory.find(fingerprint);
        } catch (error) {
          runLog(user.name, `answer memory lookup failed; continuing: ${error.message}`, "warn");
        }
      }
      if (memoryAnswer) {
        answer = resolveLearnAnswer(memoryAnswer, null).answer;
        runLog(
          user.name,
          `${chalk.gray("guess=")}${chalk.bold.cyan(answer.toUpperCase())} ${chalk.gray("source=")}${chalk.green("known video")}`,
          "success"
        );
      } else {
        let visionPrediction = null;
        if (videoFilePath && fs.existsSync(VISION_MODEL)) {
          try {
            visionPrediction = predictPlayerHand(videoFilePath);
          } catch (error) {
            runLog(user.name, error.message, "warn");
          }
        }

        const decision = resolveLearnAnswer(null, visionPrediction);
        answer = decision.answer;
        if (decision.source === "vision") {
          runLog(
            user.name,
            `${chalk.gray("guess=")}${chalk.bold.magenta(answer.toUpperCase())} ${chalk.gray("source=")}${chalk.magenta(`computer vision (${(decision.confidence * 100).toFixed(1)}%)`)}`,
            "success"
          );
        } else {
          answer = Math.random() < 0.5 ? "left" : "right";
          const source = fingerprint
            ? fs.existsSync(VISION_MODEL) ? "vision unavailable" : "random (new video; no vision model)"
            : "random (video unavailable)";
          runLog(
            user.name,
            `${chalk.gray("guess=")}${chalk.bold.yellow(answer.toUpperCase())} ${chalk.gray("source=")}${chalk.yellow(source)}`,
            "warn"
          );
        }
      }
    } else if (args.answer === "left" || args.answer === "right") answer = args.answer;
    else if (args.answer === "alternate") {
      answer = alternate ? "right" : "left";
      alternate = !alternate;
    } else answer = Math.random() < 0.5 ? "left" : "right";

    await discardTemporaryVideo(temporaryVideoDirectory, user.name);
    await sleep(randomBetween(args.stageDelayMinMs, args.stageDelayMaxMs));
    let answerJson;
    try {
      answerJson = await apiPost(user, "gypp-check-answer", {
        play_token: video.play_token,
        answer,
      }, args.verbose);
    } catch (error) {
      activeHand = false;
      if (shutdownRequested) {
        runLog(user.name, `answer result was not confirmed; exiting without starting another hand: ${error.message}`, "warn");
      }
      throw error;
    }
    consecutiveErrors = 0;

    if (!answerJson.success) {
      activeHand = false;
      runLog(user.name, `answer rejected: ${answerJson.data}`, "warn");
      if (shutdownRequested) return { stopped: false, remaining: state.remaining_chance, interrupted: true };
      continue;
    }

    const result = answerJson.data;
    if ((result.correct === "left" || result.correct === "right") && fingerprint) {
      let saved = false;
      try {
        saved = await answerMemory.remember(fingerprint, result.correct, {
          bytes: videoBytes,
          currentStage: result.current_stage,
        });
      } catch (error) {
        runLog(user.name, `answer memory save failed; continuing: ${error.message}`, "warn");
      }
      if (saved) runLog(user.name, `learned video content=${fingerprint} answer=${result.correct}`, "success");
    } else if (result.correct === "left" || result.correct === "right") {
      runLog(user.name, "correct answer was not cached because video content could not be hashed", "warn");
    }
    if (result.result === "win") {
      try {
        await updateStats(user.name, { runDelta: 1, winDelta: 1, stageDelta: 1, bestStage: Number(result.current_stage) + 1 });
      } catch (error) {
        runLog(user.name, `statistics update failed; continuing: ${error.message}`, "warn");
      }
      runLog(
        user.name,
        `${chalk.bgGreen.black.bold(" ✓ CORRECT / WIN ")} ${chalk.gray("guess=")}${chalk.bold.green(answer.toUpperCase())} ${chalk.gray("correct=")}${chalk.bold.green(String(result.correct || "unknown").toUpperCase())} ${chalk.gray("stage=")}${chalk.bold.cyan(result.current_stage)}`,
        "success"
      );
    } else {
      try {
        await updateStats(user.name, { runDelta: 1, lossDelta: 1, stageDelta: 1, bestStage: Number(result.current_stage) });
      } catch (error) {
        runLog(user.name, `statistics update failed; continuing: ${error.message}`, "warn");
      }
      runLog(
        user.name,
        `${chalk.bgRed.white.bold(" ✗ WRONG / LOSE ")} ${chalk.gray("guess=")}${chalk.bold.red(answer.toUpperCase())} ${chalk.gray("correct=")}${chalk.bold.green(String(result.correct || "unknown").toUpperCase())} ${chalk.gray("stage=")}${chalk.bold.cyan(result.current_stage)}`,
        "error"
      );
    }
    stagesPlayed++;
    activeHand = false;

    if (shutdownRequested) {
      return {
        stopped: false,
        remaining: Number(result.remaining_chance ?? video.remaining_chance ?? state.remaining_chance),
        interrupted: true,
      };
    }

    const resultStage = Number(result.current_stage);
    const resultStageLimitState = classifyStageLimit(result.current_stage, args.stage);
    const stageLimitReached = shouldPauseAfterStage(video.current_stage, result.current_stage, args.stage);
    const stageCouldNotBeVerified =
      args.stage > 0 &&
      stageLimitState === "unknown" &&
      resultStageLimitState === "unknown";

    if (stageLimitReached || stageCouldNotBeVerified) {
      const reachedStage = Number.isSafeInteger(resultStage) ? resultStage : stage;
      runLog(
        user.name,
        stageCouldNotBeVerified
          ? `stage could not be verified after this answer; pausing to avoid spending another chance`
          : `completed the current video at stage ${reachedStage}; pausing this account for today`,
        stageCouldNotBeVerified ? "warn" : "success"
      );
      return {
        stopped: false,
        remaining: Number(result.remaining_chance ?? video.remaining_chance ?? state.remaining_chance),
        dailyStageLimitReached: true,
        stage: Number.isSafeInteger(reachedStage) ? reachedStage : null,
      };
    }

    if (result.has_next) {
      const maxReached = args.maxStages > 0 && stagesPlayed >= args.maxStages;
      if (!maxReached) {
        await turnCountdown(user.name, args.turnGap);
      }
    } else {
      roundsCompleted++;
      const maxReached = args.maxStages > 0 && stagesPlayed >= args.maxStages;
      if (maxReached) break;

      state = await checkToken(user, args.verbose);
      if (state.remaining_chance <= 0) break;

      runLog(user.name, `round ${roundsCompleted} complete; next round in ${args.roundGap}s`, "warn");
      await roundCountdown(user.name, args.roundGap);
    }
  }

  const finalState = await checkToken(user, args.verbose);
  return {
    stopped: false,
    remaining: finalState.remaining_chance,
    interrupted: shutdownRequested,
  };
}

async function playUserResumable(user, args) {
  let consecutiveErrors = 0;
  let remaining = 0;

  while (consecutiveErrors < CONFIG.MAX_CONSECUTIVE_ERRORS) {
    if (shutdownRequested) return { stopped: false, remaining, interrupted: true };
    try {
      const result = await playUser(user, args);
      remaining = result.remaining;
      if (result.interrupted || shutdownRequested) return { ...result, interrupted: true };
      if (!result.stopped) return result;
      consecutiveErrors++;
      runLog(
        user.name,
        `run interrupted; resuming from current server state (${consecutiveErrors}/${CONFIG.MAX_CONSECUTIVE_ERRORS})`,
        "warn"
      );
    } catch (error) {
      if (shutdownRequested) {
        runLog(user.name, `exiting after interrupted request: ${error.message}`, "warn");
        return { stopped: false, remaining, interrupted: true };
      }
      consecutiveErrors++;
      runLog(
        user.name,
        `run error; resuming from current server state (${consecutiveErrors}/${CONFIG.MAX_CONSECUTIVE_ERRORS}): ${error.message}`,
        "warn"
      );
    }

    if (consecutiveErrors < CONFIG.MAX_CONSECUTIVE_ERRORS) {
      if (await waitForShutdownOrTimeout(Math.min(CONFIG.ERROR_COOLDOWN_MS, 1000))) {
        return { stopped: false, remaining, interrupted: true };
      }
    }
  }

  return { stopped: true, remaining };
}

async function main() {
  printBanner();
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    runLog(null, error.message, "error", "system");
    process.exitCode = 1;
    return;
  }
  if (args.help) {
    return;
  }
  if (args.version) {
    return;
  }
  if (args.verbose) {
    ensureDir(LOG_DIR);
  }
  if (args.listUsers) {
    printUsers();
    return;
  }
  if (args.stats) {
    printStats();
    return;
  }

  if (!USERS.length) {
    runLog(null, "No users configured. Copy users.example.mjs to users.mjs.", "error", "system");
    process.exitCode = 1;
    return;
  }

  let users;
  try {
    users = selectedUsers(args);
  } catch (error) {
    runLog(null, error.message, "error", "system");
    process.exitCode = 1;
    return;
  }

  if (args.status) {
    const rows = [];
    for (const user of users) {
      if (shutdownRequested) return;
      let state;
      try {
        state = await checkToken(user, args.verbose);
      } catch (error) {
        runLog(user.name, error.message, "error");
        continue;
      }
      if (shutdownRequested) return;

      let rank = null;
      let rankError = null;
      try {
        rank = await getLeaderboardRank(user, args.verbose);
      } catch (error) {
        rankError = error.message;
      }

      rows.push({
        name: user.name,
        mobile:
          state.mobile ??
          state.phone ??
          state.phone_number ??
          state.mobile_number ??
          state.user_mobile ??
          state.user?.mobile ??
          state.user?.phone ??
          user.mobile ??
          user.phone ??
          null,
        chance: state.remaining_chance,
        score: state.score,
        rank: rank,
        rankError: rankError,
      });
    }

    if (rows.length === 0) {
      runLog(null, "No users available", "warn", "system");
      return;
    }

    rows.sort((a, b) => {
      if (a.rank === null && b.rank === null) return 0;
      if (a.rank === null) return 1;
      if (b.rank === null) return -1;
      return a.rank - b.rank;
    });

    const table = new Table({
      head: [
        chalk.bold.cyan("ردیف"),
        chalk.bold.cyan("حساب"),
        chalk.bold.cyan("موبایل"),
        chalk.bold.cyan("شانس"),
        chalk.bold.cyan("امتیاز"),
        chalk.bold.cyan("رتبه"),
      ],
      colWidths: [7, 18, 16, 8, 10, 12],
      style: { head: ["cyan"], border: ["gray"] },
    });

    rows.forEach((row, index) => {
      const rankDisplay =
        row.rank !== null
          ? chalk.bold.bgHex("#F6C453").black(` #${row.rank} `)
          : chalk.bold.gray(row.rankError ? "خطا" : "بدون رتبه");
      const accountName = args.mask ? maskAccountName(row.name) : row.name;
      const mobile = row.mobile == null
        ? "—"
        : args.mask
          ? maskMobileNumber(row.mobile)
          : String(row.mobile);
      table.push([
        chalk.gray(String(index + 1)),
        chalk.bold(accountName),
        chalk.bold.hex("#55DDE0")(mobile),
        chalk.bold.yellow(String(row.chance)),
        chalk.bold.green(String(row.score)),
        rankDisplay,
      ]);
    });

    console.log(table.toString());
    return;
  }

  const dailyStageStops = new Map();

  let allUsersExhausted = true;
  const failedUsers = new Set();
  for (let index = 0; index < users.length; index++) {
    if (shutdownRequested) break;
    const user = users[index];
    if (dailyStageStops.get(user.name) === timestamp()) {
      runLog(user.name, `daily stage limit ${args.stage} already reached; resuming tomorrow`, "info");
      continue;
    }
    try {
      const result = await playUserResumable(user, args);
      if (result.interrupted || shutdownRequested) break;
      if (result.dailyStageLimitReached) {
        markDailyStageStop(user.name, dailyStageStops);
      }
      if (result.stopped) failedUsers.add(user.name);
      if (result.remaining > 0 && !result.dailyStageLimitReached) allUsersExhausted = false;
    } catch (error) {
      if (shutdownRequested) break;
      runLog(user.name, `fatal error: ${error.message}`, "error");
      failedUsers.add(user.name);
      allUsersExhausted = false;
    }
    if (index < users.length - 1) {
      if (await waitForShutdownOrTimeout(randomBetween(CONFIG.USER_SWITCH_DELAY_MIN_MS, CONFIG.USER_SWITCH_DELAY_MAX_MS))) {
        break;
      }
    }
  }

  if (shutdownRequested) return;
  if (args.check) return;
  if (!args.watch) return;

  while (true) {
    const recovering = failedUsers.size > 0;
    const nextReset = nextTehranMidnightMs();
    const target = recovering
      ? Date.now() + 1000
      : allUsersExhausted
        ? nextReset
        : Math.min(nextReset, Date.now() + CONFIG.WATCH_FALLBACK_SLEEP_MS);
    const countdownMessage = recovering
      ? "ادامه از مرحله‌ی فعلی پس از خطا"
      : allUsersExhausted
        ? "زمان تا روز بعد و بررسی بلیت روزانه"
        : "زمان تا بررسی مجدد";
    await watchCountdown(target, countdownMessage);
    if (shutdownRequested) return;
    const usersToRun = recovering
      ? users.filter((user) => failedUsers.has(user.name))
      : users.filter((user) => dailyStageStops.get(user.name) !== timestamp());
    failedUsers.clear();
    allUsersExhausted = true;
    runLog(null, recovering ? "resuming interrupted users" : "rechecking users", "info", "watch");
    for (const user of usersToRun) {
      if (shutdownRequested) return;
      try {
        const result = await playUserResumable(user, { ...args, maxStages: 0 });
        if (result.interrupted || shutdownRequested) return;
        if (result.dailyStageLimitReached) {
          markDailyStageStop(user.name, dailyStageStops);
        }
        if (result.stopped) failedUsers.add(user.name);
        if (result.remaining > 0 && !result.dailyStageLimitReached) allUsersExhausted = false;
      } catch (error) {
        if (shutdownRequested) return;
        runLog(user.name, `watch error: ${error.message}`, "warn");
        failedUsers.add(user.name);
        allUsersExhausted = false;
      }
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  process.on("SIGINT", requestGracefulShutdown);
  await main();
}
