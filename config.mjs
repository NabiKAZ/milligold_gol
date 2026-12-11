export const CONFIG = {
  API_BASE: "https://millicampaign.com/wp-json/gypp/v1",
  GAME_URL: "https://millicampaign.com/games/gol/",

  STAGE_DELAY_MIN_MS: 2500,
  STAGE_DELAY_MAX_MS: 5000,
  TURN_GAP_SECONDS: 3,
  ROUND_GAP_SECONDS: 10,
  USER_SWITCH_DELAY_MIN_MS: 3000,
  USER_SWITCH_DELAY_MAX_MS: 7000,
  WATCH_FALLBACK_SLEEP_MS: 5 * 60_000,
  MAX_CONSECUTIVE_ERRORS: 3,
  ERROR_COOLDOWN_MS: 5000,

  LOG_DIR: "logs",
  RUN_LOG_DIR: "logs-run",
  STATS_FILE: "stats.json",
  ANSWERS_FILE: "known-answers.json",
  VIDEO_DIR: "videos",
  VIDEO_HASH_TIMEOUT_MS: 120_000,
  VIDEO_HASH_MAX_BYTES: 100 * 1024 * 1024,
};
