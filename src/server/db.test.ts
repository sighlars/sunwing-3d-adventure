import test from "node:test";
import assert from "node:assert/strict";
import {
  DatabaseConfigError,
  SunwingDatabase,
  normalizeTursoUrl,
  validateUsername,
} from "./db";

const DEVICE_A = "dev_alpha_11111111111111111111";
const DEVICE_B = "dev_bravo_22222222222222222222";
const DEVICE_C = "dev_charlie_333333333333333333";

test("username validation accepts clean callsigns and rejects invalid or unsafe strings", () => {
  assert.equal(validateUsername("SkyHawk").ok, true);
  assert.equal(validateUsername("  Ace_07  ").normalized, "Ace_07");
  assert.equal(validateUsername("A").ok, false);
  assert.equal(validateUsername("ThisCallsignIsWayTooLongForBoard").ok, false);
  assert.equal(validateUsername("<script>alert(1)</script>").ok, false);
  assert.equal(validateUsername("_leading").ok, false);
});

test("normalizeTursoUrl converts libsql:// to https:// and rejects unsafe schemes", () => {
  assert.equal(
    normalizeTursoUrl("libsql://sunwing-prod-myorg.turso.io"),
    "https://sunwing-prod-myorg.turso.io"
  );
  assert.equal(
    normalizeTursoUrl("  https://sunwing-prod-myorg.turso.io/  "),
    "https://sunwing-prod-myorg.turso.io"
  );
  assert.equal(normalizeTursoUrl("http://127.0.0.1:8080"), "http://127.0.0.1:8080");
  assert.equal(normalizeTursoUrl("http://evil.example.com"), null);
  assert.equal(normalizeTursoUrl("file:///etc/passwd"), null);
  assert.equal(normalizeTursoUrl("javascript:alert(1)"), null);
});

test("unconfigured Turso database never falls back to local/memory storage and rejects with DatabaseConfigError", async () => {
  const prevUrl = process.env.TURSO_DATABASE_URL;
  const prevToken = process.env.TURSO_AUTH_TOKEN;
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;

  try {
    const missingUrlDb = new SunwingDatabase();
    assert.equal(missingUrlDb.storageMode, "unconfigured");
    await assert.rejects(() => missingUrlDb.ensureReady(), DatabaseConfigError);
    await assert.rejects(() => missingUrlDb.getLeaderboard("score"), DatabaseConfigError);
    await assert.rejects(() => missingUrlDb.claimUsername(DEVICE_A, "SkyHawk"), DatabaseConfigError);

    const missingTokenDb = new SunwingDatabase({
      tursoUrl: "libsql://sunwing-global-demo.turso.io",
      tursoAuthToken: "",
    });
    assert.equal(missingTokenDb.storageMode, "unconfigured");
    await assert.rejects(() => missingTokenDb.ensureReady(), DatabaseConfigError);

    const badUrlDb = new SunwingDatabase({
      tursoUrl: "file:///tmp/local.db",
      tursoAuthToken: "fake-token",
    });
    assert.equal(badUrlDb.storageMode, "unconfigured");
    await assert.rejects(() => badUrlDb.ensureReady(), DatabaseConfigError);
  } finally {
    if (prevUrl !== undefined) process.env.TURSO_DATABASE_URL = prevUrl;
    if (prevToken !== undefined) process.env.TURSO_AUTH_TOKEN = prevToken;
  }
});

test("fresh leaderboard starts honestly empty with zero fake or seeded players", async () => {
  const db = new SunwingDatabase(":memory:");
  try {
    assert.equal(db.storageMode, "sqlite-test");
    const scoreBoard = await db.getLeaderboard("score");
    assert.equal(scoreBoard.entries.length, 0);
    assert.equal(scoreBoard.totalPilots, 0);

    const speedBoard = await db.getLeaderboard("speed");
    assert.equal(speedBoard.entries.length, 0);
    assert.equal(speedBoard.totalPilots, 0);
  } finally {
    db.close();
  }
});

test("two devices cannot claim the same username (case-insensitive) and taken name returns free suggestions", async () => {
  const db = new SunwingDatabase(":memory:");
  try {
    const a = await db.claimUsername(DEVICE_A, "SkyHawk");
    assert.equal(a.ok, true);
    assert.equal(a.player?.username, "SkyHawk");

    // Different device tries same username with different casing -> rejected with suggestions
    const b = await db.claimUsername(DEVICE_B, "skyhawk");
    assert.equal(b.ok, false);
    assert.equal(b.code, "TAKEN");
    assert.ok(Array.isArray(b.suggestions) && b.suggestions.length >= 2);

    // Claiming one of the suggested names succeeds immediately
    const bRetry = await db.claimUsername(DEVICE_B, b.suggestions![0]);
    assert.equal(bRetry.ok, true);
    assert.equal(bRetry.player?.username, b.suggestions![0]);

    // Same device reclaiming its own name is idempotent
    const aAgain = await db.claimUsername(DEVICE_A, "SkyHawk");
    assert.equal(aAgain.ok, true);
    assert.equal(aAgain.changed, false);

    // Device A renames -> old name becomes available for Device C
    const aRename = await db.claimUsername(DEVICE_A, "SunStriker");
    assert.equal(aRename.ok, true);
    assert.equal(aRename.player?.username, "SunStriker");

    const cClaim = await db.claimUsername(DEVICE_C, "SkyHawk");
    assert.equal(cClaim.ok, true);
    assert.equal(cClaim.player?.username, "SkyHawk");
  } finally {
    db.close();
  }
});

test("runs persist personal bests, fastest victory times, and accurate live rankings", async () => {
  const db = new SunwingDatabase(":memory:");
  try {
    await db.claimUsername(DEVICE_A, "FalconOne");
    await db.claimUsername(DEVICE_B, "NovaWing");

    // Device A posts a defeat run with 1800 score
    const r1 = await db.recordRun(DEVICE_A, {
      score: 1800,
      mode: "quest",
      outcome: "defeat",
      elapsedSec: 72.5,
      relaysClaimed: 4,
      coresDestroyed: 0,
      maxCombo: 3,
      enemiesDowned: 4,
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.isNewBest, true);
    assert.equal(r1.rank, 1);
    assert.equal(r1.player?.wins, 0);

    // Device B posts a victory run with 3200 score in 104s -> jumps to #1
    const r2 = await db.recordRun(DEVICE_B, {
      score: 3200,
      mode: "quest",
      outcome: "victory",
      elapsedSec: 104.2,
      relaysClaimed: 6,
      coresDestroyed: 3,
      maxCombo: 6,
      enemiesDowned: 9,
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.rank, 1);
    assert.equal(r2.player?.wins, 1);
    assert.equal(r2.player?.bestTimeSec, 104.2);

    // Device A posts a lower score (900) -> does NOT overwrite best_score (1800), total_runs increments to 2
    const r3 = await db.recordRun(DEVICE_A, {
      score: 900,
      mode: "quest",
      outcome: "defeat",
      elapsedSec: 45,
      relaysClaimed: 2,
      coresDestroyed: 0,
      maxCombo: 2,
      enemiesDowned: 2,
    });
    assert.equal(r3.ok, true);
    assert.equal(r3.isNewBest, false);
    assert.equal(r3.player?.bestScore, 1800);
    assert.equal(r3.player?.totalRuns, 2);
    assert.equal(r3.rank, 2);
    assert.equal(r3.pointsToNextRank, 1400);
    assert.equal(r3.nextPilotName, "NovaWing");

    // Device A posts a faster victory (91.5s) with score 2900 -> still #2 by score, #1 by speed!
    const r4 = await db.recordRun(DEVICE_A, {
      score: 2900,
      mode: "quest",
      outcome: "victory",
      elapsedSec: 91.5,
      relaysClaimed: 6,
      coresDestroyed: 3,
      maxCombo: 5,
      enemiesDowned: 7,
    });
    assert.equal(r4.ok, true);
    assert.equal(r4.isNewBest, true);
    assert.equal(r4.rank, 2);

    const scoreBoard = await db.getLeaderboard("score", 20, DEVICE_A);
    assert.equal(scoreBoard.entries.length, 2);
    assert.equal(scoreBoard.entries[0].username, "NovaWing");
    assert.equal(scoreBoard.entries[0].isMe, false);
    assert.equal(scoreBoard.entries[1].username, "FalconOne");
    assert.equal(scoreBoard.entries[1].isMe, true);

    const speedBoard = await db.getLeaderboard("speed", 20, DEVICE_A);
    assert.equal(speedBoard.entries.length, 2);
    assert.equal(speedBoard.entries[0].username, "FalconOne");
    assert.equal(speedBoard.entries[0].bestTimeSec, 91.5);
    assert.equal(speedBoard.entries[1].username, "NovaWing");

    // Ensure no sensitive device_hash leaks into serialized leaderboard output
    const json = JSON.stringify(scoreBoard);
    assert.equal(json.includes("device_hash"), false);
    assert.equal(json.includes(DEVICE_A), false);
  } finally {
    db.close();
  }
});

test("recordRun auto-restores a player on a fresh DB when username is available, and blocks hijacking another device's name", async () => {
  const db = new SunwingDatabase(":memory:");
  try {
    // Simulate a fresh DB instance receiving a run from Device A with its cached username
    const recovered = await db.recordRun(DEVICE_A, {
      score: 2450,
      mode: "quest",
      outcome: "victory",
      elapsedSec: 98.4,
      relaysClaimed: 6,
      coresDestroyed: 3,
      maxCombo: 5,
      enemiesDowned: 6,
      username: "SkyAce99",
    });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.player?.username, "SkyAce99");
    assert.equal(recovered.player?.bestScore, 2450);

    // Device B tries to submit a run using Device A's username -> must be blocked!
    const hijack = await db.recordRun(DEVICE_B, {
      score: 9999,
      mode: "quest",
      outcome: "victory",
      elapsedSec: 50,
      relaysClaimed: 6,
      coresDestroyed: 3,
      maxCombo: 9,
      enemiesDowned: 12,
      username: "skyace99",
    });
    assert.equal(hijack.ok, false);
    assert.equal(hijack.code, "NO_PLAYER");

    // Device A's score remains untouched
    const me = await db.getPlayerByDevice(DEVICE_A);
    assert.equal(me?.bestScore, 2450);
  } finally {
    db.close();
  }
});

test("claimed players appear immediately on Top Scores and live in-flight progress updates without inflating totalRuns", async () => {
  const db = new SunwingDatabase(":memory:");
  try {
    await db.claimUsername(DEVICE_A, "AcePilot");
    await db.claimUsername(DEVICE_B, "WingMate");

    // Device A finishes a winning run, Device B has only claimed a username so far
    await db.recordRun(DEVICE_A, {
      score: 5200,
      mode: "quest",
      outcome: "victory",
      elapsedSec: 68.2,
      relaysClaimed: 6,
      coresDestroyed: 3,
      maxCombo: 5,
      enemiesDowned: 8,
    });

    // Both players appear on Top Scores immediately; Fastest Wins still shows only boss winners
    const initialBoard = await db.getLeaderboard("score", 20, DEVICE_A);
    assert.equal(initialBoard.totalPilots, 2);
    assert.equal(initialBoard.entries.length, 2);
    assert.equal(initialBoard.entries[0].username, "AcePilot");
    assert.equal(initialBoard.entries[1].username, "WingMate");
    assert.equal(initialBoard.entries[1].bestScore, 0);

    const speedBoard = await db.getLeaderboard("speed", 20, DEVICE_A);
    assert.equal(speedBoard.entries.length, 1);
    assert.equal(speedBoard.entries[0].username, "AcePilot");

    // Device B syncs live mid-flight progress (before gameover!)
    const p1 = await db.recordProgress(DEVICE_B, {
      score: 1850,
      mode: "quest",
      relaysClaimed: 2,
      maxCombo: 3,
    });
    assert.equal(p1.ok, true);
    assert.equal(p1.improved, true);
    assert.equal(p1.player?.bestScore, 1850);
    assert.equal(p1.player?.bestRelays, 2);
    assert.equal(p1.player?.totalRuns, 0);
    assert.equal(p1.player?.wins, 0);
    assert.equal(p1.rank, 2);

    // Lower live checkpoint never overwrites higher personal best
    const p2 = await db.recordProgress(DEVICE_B, {
      score: 900,
      mode: "quest",
      relaysClaimed: 1,
      maxCombo: 2,
    });
    assert.equal(p2.ok, true);
    assert.equal(p2.improved, false);
    assert.equal(p2.player?.bestScore, 1850);

    // Global leaderboard reflects Device B's live score immediately for Device A!
    const liveBoard = await db.getLeaderboard("score", 20, DEVICE_A);
    assert.equal(liveBoard.entries[1].username, "WingMate");
    assert.equal(liveBoard.entries[1].bestScore, 1850);
    assert.equal(liveBoard.entries[1].bestRelays, 2);
  } finally {
    db.close();
  }
});

