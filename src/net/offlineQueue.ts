import type { RunSummary } from "../game/types";
import type {
  ClaimResponse,
  PlayerProfile,
  ServiceErrorCode,
  SubmitRunResponse,
} from "./leaderboardClient";

export const OFFLINE_QUEUE_STORAGE_KEY = "sunwing_offline_queue_v1";
export const MAX_OFFLINE_QUEUE_ITEMS = 25;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface QueuedRunItem {
  id: string;
  kind: "run";
  summary: RunSummary;
  username?: string;
  queuedAt: number;
}

export interface QueuedProgressItem {
  id: string;
  kind: "progress";
  score: number;
  relaysClaimed: number;
  maxCombo: number;
  username?: string;
  queuedAt: number;
}

export type OfflineQueueItem = QueuedRunItem | QueuedProgressItem;

export interface SyncProgressResponseLike {
  ok: boolean;
  code?: string;
  improved?: boolean;
  player?: PlayerProfile;
  rank?: number;
}

export interface OfflineFlushHandlers {
  claimUsername: (username: string) => Promise<ClaimResponse>;
  submitRun: (summary: RunSummary, username?: string | null) => Promise<SubmitRunResponse>;
  syncProgress: (
    progress: {
      score: number;
      mode: "quest" | "freeflight";
      relaysClaimed: number;
      maxCombo: number;
    },
    username?: string | null
  ) => Promise<SyncProgressResponseLike>;
  getFallbackUsername?: () => string | null;
}

export interface OfflineFlushResult {
  syncedCount: number;
  remainingCount: number;
  latestPlayer: PlayerProfile | null;
  lastRunResult: SubmitRunResponse | null;
  usernameConflict: string | null;
  needsUsername: boolean;
}

function isRetryableServiceCode(code: string | undefined): code is ServiceErrorCode {
  return (
    code === "OFFLINE" ||
    code === "DB_NOT_CONFIGURED" ||
    code === "DB_UNAVAILABLE" ||
    code === "NETWORK_ERROR"
  );
}

function isValidQueueItem(raw: unknown): raw is OfflineQueueItem {
  if (!raw || typeof raw !== "object") return false;
  const item = raw as Record<string, unknown>;
  if (typeof item.id !== "string" || typeof item.queuedAt !== "number") return false;
  if (item.kind === "run") {
    const s = item.summary as Record<string, unknown> | undefined;
    return Boolean(
      s &&
        typeof s === "object" &&
        s.mode === "quest" &&
        typeof s.score === "number" &&
        Number.isFinite(s.score) &&
        (s.outcome === "victory" || s.outcome === "defeat")
    );
  }
  if (item.kind === "progress") {
    return (
      typeof item.score === "number" &&
      Number.isFinite(item.score) &&
      item.score > 0 &&
      typeof item.relaysClaimed === "number" &&
      typeof item.maxCombo === "number"
    );
  }
  return false;
}

export function loadOfflineQueue(storage: StorageLike | null | undefined): OfflineQueueItem[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(OFFLINE_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidQueueItem).slice(-MAX_OFFLINE_QUEUE_ITEMS);
  } catch {
    return [];
  }
}

export function saveOfflineQueue(
  storage: StorageLike | null | undefined,
  items: OfflineQueueItem[]
): void {
  if (!storage) return;
  try {
    if (items.length === 0) {
      storage.removeItem(OFFLINE_QUEUE_STORAGE_KEY);
      return;
    }
    const trimmed = items.slice(-MAX_OFFLINE_QUEUE_ITEMS);
    storage.setItem(OFFLINE_QUEUE_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore quota or restricted storage failures
  }
}

export function enqueueOfflineRun(
  storage: StorageLike | null | undefined,
  summary: RunSummary,
  username?: string | null,
  now = Date.now()
): OfflineQueueItem[] {
  if (summary.mode !== "quest") return loadOfflineQueue(storage);
  const cleanUser = username?.trim() || undefined;
  const current = loadOfflineQueue(storage);

  // Deduplicate exact same finished run if already queued
  const runFingerprint = `${summary.outcome}:${Math.round(summary.score)}:${summary.elapsedSec.toFixed(2)}:${summary.relaysClaimed}`;
  const alreadyQueued = current.some(
    (item) =>
      item.kind === "run" &&
      `${item.summary.outcome}:${Math.round(item.summary.score)}:${item.summary.elapsedSec.toFixed(2)}:${item.summary.relaysClaimed}` ===
        runFingerprint
  );
  if (alreadyQueued) return current;

  // Drop any redundant progress checkpoint whose score is <= this finished run
  const filtered = current.filter(
    (item) => !(item.kind === "progress" && item.score <= Math.round(summary.score))
  );

  const nextItem: QueuedRunItem = {
    id: `run_${now}_${Math.round(summary.score)}`,
    kind: "run",
    summary: {
      ...summary,
      score: Math.round(summary.score),
      bestScore: Math.round(summary.bestScore),
    },
    username: cleanUser,
    queuedAt: now,
  };

  let next = [...filtered, nextItem];
  if (next.length > MAX_OFFLINE_QUEUE_ITEMS) {
    // Keep highest-scoring run + most recent runs
    const runs = next.filter((i): i is QueuedRunItem => i.kind === "run");
    const bestRun = runs.reduce((best, r) => (r.summary.score > best.summary.score ? r : best), runs[0]);
    const recent = next.slice(-(MAX_OFFLINE_QUEUE_ITEMS - 1));
    next = recent.some((i) => i.id === bestRun.id)
      ? next.slice(-MAX_OFFLINE_QUEUE_ITEMS)
      : [bestRun, ...recent];
  }

  saveOfflineQueue(storage, next);
  return next;
}

export function enqueueOfflineProgress(
  storage: StorageLike | null | undefined,
  progress: {
    score: number;
    mode: "quest" | "freeflight";
    relaysClaimed: number;
    maxCombo: number;
  },
  username?: string | null,
  now = Date.now()
): OfflineQueueItem[] {
  if (progress.mode !== "quest") return loadOfflineQueue(storage);
  const roundedScore = Math.round(progress.score);
  if (!Number.isFinite(roundedScore) || roundedScore <= 0) return loadOfflineQueue(storage);

  const cleanUser = username?.trim() || undefined;
  const current = loadOfflineQueue(storage);

  // If a queued completed run already has >= this score and relays, no need for a lower checkpoint
  const supersededByRun = current.some(
    (item) =>
      item.kind === "run" &&
      item.summary.score >= roundedScore &&
      item.summary.relaysClaimed >= progress.relaysClaimed
  );
  if (supersededByRun) return current;

  const existingIdx = current.findIndex((item) => item.kind === "progress");
  if (existingIdx >= 0) {
    const existing = current[existingIdx] as QueuedProgressItem;
    const merged: QueuedProgressItem = {
      ...existing,
      score: Math.max(existing.score, roundedScore),
      relaysClaimed: Math.max(existing.relaysClaimed, progress.relaysClaimed),
      maxCombo: Math.max(existing.maxCombo, progress.maxCombo),
      username: cleanUser ?? existing.username,
      queuedAt: now,
    };
    const next = [...current];
    next[existingIdx] = merged;
    saveOfflineQueue(storage, next);
    return next;
  }

  const nextItem: QueuedProgressItem = {
    id: `prog_${now}`,
    kind: "progress",
    score: roundedScore,
    relaysClaimed: progress.relaysClaimed,
    maxCombo: progress.maxCombo,
    username: cleanUser,
    queuedAt: now,
  };
  const next = [...current, nextItem].slice(-MAX_OFFLINE_QUEUE_ITEMS);
  saveOfflineQueue(storage, next);
  return next;
}

export async function flushOfflineQueue(
  storage: StorageLike | null | undefined,
  handlers: OfflineFlushHandlers
): Promise<OfflineFlushResult> {
  const queue = loadOfflineQueue(storage);
  if (queue.length === 0) {
    return {
      syncedCount: 0,
      remainingCount: 0,
      latestPlayer: null,
      lastRunResult: null,
      usernameConflict: null,
      needsUsername: false,
    };
  }

  let syncedCount = 0;
  let latestPlayer: PlayerProfile | null = null;
  let lastRunResult: SubmitRunResponse | null = null;
  let usernameConflict: string | null = null;
  let needsUsername = false;

  const remaining = [...queue];

  while (remaining.length > 0) {
    const item = remaining[0];
    const fallbackName = handlers.getFallbackUsername?.()?.trim() || undefined;
    const candidateName = fallbackName || item.username?.trim() || undefined;

    if (item.kind === "run") {
      let res = await handlers.submitRun(item.summary, candidateName);

      if (!res.ok && res.code === "NO_PLAYER") {
        if (!candidateName) {
          needsUsername = true;
          break;
        }
        const claimed = await handlers.claimUsername(candidateName);
        if (claimed.ok && claimed.player) {
          latestPlayer = claimed.player;
          res = await handlers.submitRun(item.summary, claimed.player.username);
        } else if (claimed.code === "TAKEN") {
          usernameConflict = candidateName;
          break;
        } else if (isRetryableServiceCode(claimed.code)) {
          break;
        } else {
          needsUsername = true;
          break;
        }
      }

      if (res.ok) {
        syncedCount++;
        lastRunResult = res;
        if (res.player) latestPlayer = res.player;
        remaining.shift();
        saveOfflineQueue(storage, remaining);
        continue;
      }

      if (isRetryableServiceCode(res.code)) {
        break;
      }

      // Drop permanently malformed payload so it doesn't poison the queue
      if (res.code === "INVALID_PAYLOAD" || res.code === "INVALID_DEVICE") {
        remaining.shift();
        saveOfflineQueue(storage, remaining);
        continue;
      }

      break;
    }

    // item.kind === "progress"
    let res = await handlers.syncProgress(
      {
        score: item.score,
        mode: "quest",
        relaysClaimed: item.relaysClaimed,
        maxCombo: item.maxCombo,
      },
      candidateName
    );

    if (!res.ok && res.code === "NO_PLAYER") {
      if (!candidateName) {
        needsUsername = true;
        break;
      }
      const claimed = await handlers.claimUsername(candidateName);
      if (claimed.ok && claimed.player) {
        latestPlayer = claimed.player;
        res = await handlers.syncProgress(
          {
            score: item.score,
            mode: "quest",
            relaysClaimed: item.relaysClaimed,
            maxCombo: item.maxCombo,
          },
          claimed.player.username
        );
      } else if (claimed.code === "TAKEN") {
        usernameConflict = candidateName;
        break;
      } else if (isRetryableServiceCode(claimed.code)) {
        break;
      } else {
        needsUsername = true;
        break;
      }
    }

    if (res.ok) {
      syncedCount++;
      if (res.player) latestPlayer = res.player;
      remaining.shift();
      saveOfflineQueue(storage, remaining);
      continue;
    }

    if (isRetryableServiceCode(res.code) || !res.code) {
      break;
    }

    if (res.code === "INVALID_PAYLOAD" || res.code === "INVALID_DEVICE") {
      remaining.shift();
      saveOfflineQueue(storage, remaining);
      continue;
    }

    break;
  }

  return {
    syncedCount,
    remainingCount: remaining.length,
    latestPlayer,
    lastRunResult,
    usernameConflict,
    needsUsername,
  };
}
