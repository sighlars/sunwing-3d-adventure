import test from "node:test";
import assert from "node:assert/strict";
import {
  enqueueOfflineProgress,
  enqueueOfflineRun,
  flushOfflineQueue,
  loadOfflineQueue,
  type StorageLike,
} from "./offlineQueue";
import type { RunSummary } from "../game/types";
import type { PlayerProfile } from "./leaderboardClient";

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function makeRunSummary(score: number, outcome: "victory" | "defeat" = "victory"): RunSummary {
  return {
    outcome,
    mode: "quest",
    score,
    bestScore: score,
    elapsedSec: 64.5,
    relaysClaimed: outcome === "victory" ? 6 : 3,
    totalRelays: 6,
    coresDestroyed: outcome === "victory" ? 3 : 0,
    totalCores: 3,
    enemiesDowned: 5,
    maxCombo: 4,
    damageTaken: 1,
  };
}

const MOCK_PLAYER: PlayerProfile = {
  id: 1,
  username: "SkyAce",
  bestScore: 5400,
  bestTimeSec: 64.5,
  bestCombo: 4,
  bestRelays: 6,
  bestOutcome: "victory",
  wins: 1,
  totalRuns: 1,
  rank: 1,
  updatedAt: 1000,
};

test("enqueueOfflineProgress merges into one high-watermark checkpoint and drops when superseded by a higher finished run", () => {
  const storage = createMemoryStorage();

  enqueueOfflineProgress(storage, { score: 1200, mode: "quest", relaysClaimed: 1, maxCombo: 2 }, "SkyAce", 100);
  enqueueOfflineProgress(storage, { score: 2600, mode: "quest", relaysClaimed: 3, maxCombo: 4 }, "SkyAce", 200);
  // Lower checkpoint never overwrites higher watermark
  enqueueOfflineProgress(storage, { score: 900, mode: "quest", relaysClaimed: 1, maxCombo: 1 }, "SkyAce", 300);

  let items = loadOfflineQueue(storage);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "progress");
  if (items[0].kind === "progress") {
    assert.equal(items[0].score, 2600);
    assert.equal(items[0].relaysClaimed, 3);
    assert.equal(items[0].maxCombo, 4);
  }

  // Free flight is ignored
  enqueueOfflineProgress(storage, { score: 9999, mode: "freeflight", relaysClaimed: 6, maxCombo: 9 }, "SkyAce", 350);
  assert.equal(loadOfflineQueue(storage).length, 1);

  // Finishing a higher Quest run replaces the lower progress checkpoint
  items = enqueueOfflineRun(storage, makeRunSummary(5400, "victory"), "SkyAce", 400);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "run");
});

test("flushOfflineQueue uploads queued runs & checkpoints on reconnect and preserves remaining items on transient outage", async () => {
  const storage = createMemoryStorage();
  enqueueOfflineRun(storage, makeRunSummary(3200, "defeat"), "SkyAce", 100);
  enqueueOfflineRun(storage, makeRunSummary(5400, "victory"), "SkyAce", 200);

  let attempts = 0;
  const firstFlush = await flushOfflineQueue(storage, {
    claimUsername: async () => ({ ok: true, player: MOCK_PLAYER }),
    submitRun: async (summary) => {
      attempts++;
      if (attempts === 2) {
        return { ok: false, code: "NETWORK_ERROR", error: "Connection dropped" };
      }
      return { ok: true, player: { ...MOCK_PLAYER, bestScore: summary.score }, rank: 1 };
    },
    syncProgress: async () => ({ ok: true }),
  });

  // First run synced and removed; second run kept safely for next retry
  assert.equal(firstFlush.syncedCount, 1);
  assert.equal(firstFlush.remainingCount, 1);
  assert.equal(loadOfflineQueue(storage).length, 1);

  // Second reconnect drains the remaining run cleanly
  const secondFlush = await flushOfflineQueue(storage, {
    claimUsername: async () => ({ ok: true, player: MOCK_PLAYER }),
    submitRun: async (summary) => ({
      ok: true,
      player: { ...MOCK_PLAYER, bestScore: summary.score },
      rank: 1,
    }),
    syncProgress: async () => ({ ok: true }),
  });

  assert.equal(secondFlush.syncedCount, 1);
  assert.equal(secondFlush.remainingCount, 0);
  assert.equal(loadOfflineQueue(storage).length, 0);
  assert.equal(secondFlush.latestPlayer?.bestScore, 5400);
});

test("flushOfflineQueue auto-claims username on NO_PLAYER and preserves queue on TAKEN conflict", async () => {
  const storage = createMemoryStorage();
  enqueueOfflineRun(storage, makeRunSummary(4100, "victory"), "TakenAce", 100);

  const conflictRes = await flushOfflineQueue(storage, {
    claimUsername: async () => ({ ok: false, code: "TAKEN", error: "Already taken" }),
    submitRun: async () => ({ ok: false, code: "NO_PLAYER" }),
    syncProgress: async () => ({ ok: false, code: "NO_PLAYER" }),
  });

  assert.equal(conflictRes.syncedCount, 0);
  assert.equal(conflictRes.remainingCount, 1);
  assert.equal(conflictRes.usernameConflict, "TakenAce");

  // Once the player picks a free fallback username, the queued run immediately syncs!
  let submittedWith: string | null | undefined;
  const resolvedRes = await flushOfflineQueue(storage, {
    getFallbackUsername: () => "FreshAce99",
    claimUsername: async (name) => ({ ok: true, player: { ...MOCK_PLAYER, username: name } }),
    submitRun: async (_summary, username) => {
      submittedWith = username;
      return { ok: true, player: { ...MOCK_PLAYER, username: username || "FreshAce99" }, rank: 1 };
    },
    syncProgress: async () => ({ ok: true }),
  });

  assert.equal(resolvedRes.syncedCount, 1);
  assert.equal(resolvedRes.remainingCount, 0);
  assert.equal(submittedWith, "FreshAce99");
});
