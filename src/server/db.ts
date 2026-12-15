import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync as NodeDatabaseSync } from "node:sqlite";

type DatabaseSyncCtor = new (location: string) => NodeDatabaseSync;

function loadSqliteCtor(): DatabaseSyncCtor | null {
  try {
    const req = createRequire(import.meta.url);
    const mod = req("node:sqlite") as { DatabaseSync?: DatabaseSyncCtor };
    return typeof mod?.DatabaseSync === "function" ? mod.DatabaseSync : null;
  } catch {
    return null;
  }
}

export type LeaderboardSort = "score" | "speed";
export type PersistedOutcome = "victory" | "defeat";
export type PersistedMode = "quest" | "freeflight";

export interface PlayerProfile {
  id: number;
  username: string;
  bestScore: number;
  bestTimeSec: number | null;
  bestCombo: number;
  bestRelays: number;
  bestOutcome: "victory" | "defeat" | "none";
  wins: number;
  totalRuns: number;
  rank: number | null;
  updatedAt: number;
}

export interface LeaderboardEntry {
  rank: number;
  username: string;
  bestScore: number;
  bestTimeSec: number | null;
  bestCombo: number;
  bestRelays: number;
  bestOutcome: "victory" | "defeat" | "none";
  wins: number;
  totalRuns: number;
  updatedAt: number;
  isMe: boolean;
}

export interface LeaderboardSnapshot {
  sort: LeaderboardSort;
  entries: LeaderboardEntry[];
  totalPilots: number;
  viewer: PlayerProfile | null;
  updatedAt: number;
}

export interface ClaimResult {
  ok: boolean;
  code?: "INVALID" | "TAKEN" | "INVALID_DEVICE";
  error?: string;
  suggestions?: string[];
  player?: PlayerProfile;
  changed?: boolean;
}

export interface SubmitRunPayload {
  score: number;
  mode: PersistedMode;
  outcome: PersistedOutcome;
  elapsedSec: number;
  relaysClaimed: number;
  coresDestroyed: number;
  maxCombo: number;
  enemiesDowned: number;
  username?: string;
}

export interface SubmitRunResult {
  ok: boolean;
  code?: "NO_PLAYER" | "INVALID_DEVICE" | "INVALID_PAYLOAD";
  error?: string;
  player?: PlayerProfile;
  rank?: number;
  totalPilots?: number;
  isNewBest?: boolean;
  pointsToNextRank?: number | null;
  nextPilotName?: string | null;
}

interface PlayerRow {
  id: number;
  username: string;
  best_score: number;
  best_time_sec: number | null;
  best_combo: number;
  best_relays: number;
  best_outcome: "victory" | "defeat" | "none";
  wins: number;
  total_runs: number;
  updated_at: number;
}

const USERNAME_MIN_LEN = 2;
const USERNAME_MAX_LEN = 18;
const USERNAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9 _-]{1,17}$/;
const DEVICE_TOKEN_REGEX = /^[A-Za-z0-9_-]{16,128}$/;

export function normalizeUsername(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/\s+/g, " ");
}

export function validateUsername(raw: unknown): {
  ok: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = normalizeUsername(raw);
  if (normalized.length < USERNAME_MIN_LEN) {
    return { ok: false, normalized, error: "Username needs at least 2 characters." };
  }
  if (normalized.length > USERNAME_MAX_LEN) {
    return { ok: false, normalized, error: "Keep usernames to 18 characters or fewer." };
  }
  if (!USERNAME_REGEX.test(normalized)) {
    return {
      ok: false,
      normalized,
      error: "Start with a letter or number; use letters, numbers, spaces, - or _.",
    };
  }
  return { ok: true, normalized };
}

export function validateDeviceToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!DEVICE_TOKEN_REGEX.test(trimmed)) return null;
  return trimmed;
}

export function hashDeviceToken(token: string): string {
  return createHash("sha256").update(`sunwing:device:v1:${token}`).digest("hex");
}

function clampInt(value: unknown, min: number, max: number, fallback = min): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function clampFloat(value: unknown, min: number, max: number, fallback = min): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

const HOUSE_ACES: Array<{
  seedKey: string;
  username: string;
  bestScore: number;
  bestTimeSec: number | null;
  bestCombo: number;
  bestRelays: number;
  bestOutcome: "victory" | "defeat";
  wins: number;
  totalRuns: number;
  offsetMs: number;
}> = [
  {
    seedKey: "house_ace_solaris_v1_0001",
    username: "SOLARIS",
    bestScore: 3850,
    bestTimeSec: 108.4,
    bestCombo: 7,
    bestRelays: 6,
    bestOutcome: "victory",
    wins: 3,
    totalRuns: 5,
    offsetMs: 420_000,
  },
  {
    seedKey: "house_ace_vanguard_v1_0002",
    username: "VANGUARD",
    bestScore: 2940,
    bestTimeSec: 124.2,
    bestCombo: 5,
    bestRelays: 6,
    bestOutcome: "victory",
    wins: 2,
    totalRuns: 4,
    offsetMs: 360_000,
  },
  {
    seedKey: "house_ace_kestrel_v1_0003",
    username: "KESTREL",
    bestScore: 2180,
    bestTimeSec: null,
    bestCombo: 4,
    bestRelays: 5,
    bestOutcome: "defeat",
    wins: 0,
    totalRuns: 3,
    offsetMs: 300_000,
  },
  {
    seedKey: "house_ace_zephyr_v1_0004",
    username: "ZEPHYR",
    bestScore: 1620,
    bestTimeSec: null,
    bestCombo: 3,
    bestRelays: 4,
    bestOutcome: "defeat",
    wins: 0,
    totalRuns: 2,
    offsetMs: 240_000,
  },
  {
    seedKey: "house_ace_orion_v1_0005",
    username: "ORION",
    bestScore: 1150,
    bestTimeSec: null,
    bestCombo: 2,
    bestRelays: 3,
    bestOutcome: "defeat",
    wins: 0,
    totalRuns: 2,
    offsetMs: 180_000,
  },
];

export class SunwingDatabase {
  private readonly db: NodeDatabaseSync | null;
  private readonly memPlayers = new Map<string, PlayerRow>();
  private nextMemId = 1;

  constructor(dbPath?: string, seedHouseAces = true) {
    const defaultPath = process.env.SUNWING_DB_PATH
      ? path.resolve(process.env.SUNWING_DB_PATH)
      : process.env.VERCEL
        ? path.join(tmpdir(), "sunwing-data", "sunwing.db")
        : path.resolve(process.cwd(), "data", "sunwing.db");

    const requestedPath = dbPath ?? defaultPath;
    this.db = this.openWritableDatabase(requestedPath);
    if (this.db) {
      this.initSchema();
      if (seedHouseAces) {
        this.seedInitialAcesIfEmpty();
      }
    } else if (seedHouseAces) {
      this.seedMemoryAces();
    }
  }

  private openWritableDatabase(requestedPath: string): NodeDatabaseSync | null {
    const DatabaseSyncCtor = loadSqliteCtor();
    if (!DatabaseSyncCtor) return null;
    if (requestedPath === ":memory:") {
      return new DatabaseSyncCtor(":memory:");
    }
    try {
      mkdirSync(path.dirname(requestedPath), { recursive: true });
      return new DatabaseSyncCtor(requestedPath);
    } catch {
      const fallbackPath = path.join(tmpdir(), "sunwing-data", "sunwing.db");
      try {
        mkdirSync(path.dirname(fallbackPath), { recursive: true });
        return new DatabaseSyncCtor(fallbackPath);
      } catch {
        try {
          return new DatabaseSyncCtor(":memory:");
        } catch {
          return null;
        }
      }
    }
  }

  private seedMemoryAces(): void {
    const now = Date.now();
    for (const ace of HOUSE_ACES) {
      const ts = now - ace.offsetMs;
      const hash = hashDeviceToken(ace.seedKey);
      this.memPlayers.set(hash, {
        id: this.nextMemId++,
        username: ace.username,
        best_score: ace.bestScore,
        best_time_sec: ace.bestTimeSec,
        best_combo: ace.bestCombo,
        best_relays: ace.bestRelays,
        best_outcome: ace.bestOutcome,
        wins: ace.wins,
        total_runs: ace.totalRuns,
        updated_at: ts,
      });
    }
  }

  public close(): void {
    this.db?.close();
  }

  private initSchema(): void {
    if (!this.db) return;
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS players (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_hash TEXT UNIQUE NOT NULL,
        username TEXT NOT NULL,
        username_lower TEXT UNIQUE NOT NULL,
        best_score INTEGER NOT NULL DEFAULT 0,
        best_time_sec REAL,
        best_combo INTEGER NOT NULL DEFAULT 1,
        best_relays INTEGER NOT NULL DEFAULT 0,
        best_outcome TEXT NOT NULL DEFAULT 'none',
        wins INTEGER NOT NULL DEFAULT 0,
        total_runs INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        score INTEGER NOT NULL,
        mode TEXT NOT NULL,
        outcome TEXT NOT NULL,
        elapsed_sec REAL NOT NULL,
        relays_claimed INTEGER NOT NULL,
        cores_destroyed INTEGER NOT NULL,
        max_combo INTEGER NOT NULL,
        enemies_downed INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_players_rank_score
        ON players (best_score DESC, COALESCE(best_time_sec, 999999) ASC, updated_at ASC);

      CREATE INDEX IF NOT EXISTS idx_players_rank_speed
        ON players (wins DESC, COALESCE(best_time_sec, 999999) ASC, best_score DESC);

      CREATE INDEX IF NOT EXISTS idx_runs_player_time
        ON runs (player_id, created_at DESC);
    `);
  }

  private seedInitialAcesIfEmpty(): void {
    if (!this.db) return;
    const countRow = this.db.prepare("SELECT COUNT(*) AS cnt FROM players").get() as {
      cnt: number;
    };
    if (countRow.cnt > 0) return;

    const now = Date.now();
    const insertPlayer = this.db.prepare(`
      INSERT INTO players (
        device_hash, username, username_lower, best_score, best_time_sec,
        best_combo, best_relays, best_outcome, wins, total_runs, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertRun = this.db.prepare(`
      INSERT INTO runs (
        player_id, score, mode, outcome, elapsed_sec,
        relays_claimed, cores_destroyed, max_combo, enemies_downed, created_at
      ) VALUES (?, ?, 'quest', ?, ?, ?, ?, ?, ?, ?)
    `);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const ace of HOUSE_ACES) {
        const ts = now - ace.offsetMs;
        const result = insertPlayer.run(
          hashDeviceToken(ace.seedKey),
          ace.username,
          ace.username.toLowerCase(),
          ace.bestScore,
          ace.bestTimeSec,
          ace.bestCombo,
          ace.bestRelays,
          ace.bestOutcome,
          ace.wins,
          ace.totalRuns,
          ts,
          ts
        );
        const playerId = Number(result.lastInsertRowid);
        insertRun.run(
          playerId,
          ace.bestScore,
          ace.bestOutcome,
          ace.bestTimeSec ?? 78,
          ace.bestRelays,
          ace.bestOutcome === "victory" ? 3 : 0,
          ace.bestCombo,
          ace.bestOutcome === "victory" ? 8 : 4,
          ts
        );
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private computeScoreRank(player: PlayerRow): number | null {
    if (player.best_score <= 0) return null;
    if (!this.db) {
      let higher = 0;
      const pTime = player.best_time_sec ?? 999999;
      for (const other of this.memPlayers.values()) {
        if (other.best_score <= 0) continue;
        const oTime = other.best_time_sec ?? 999999;
        if (
          other.best_score > player.best_score ||
          (other.best_score === player.best_score && oTime < pTime) ||
          (other.best_score === player.best_score &&
            oTime === pTime &&
            other.updated_at < player.updated_at)
        ) {
          higher++;
        }
      }
      return higher + 1;
    }
    const row = this.db
      .prepare(
        `
        SELECT COUNT(*) + 1 AS rank_num
        FROM players
        WHERE best_score > 0
          AND (
            best_score > ?
            OR (best_score = ? AND COALESCE(best_time_sec, 999999) < COALESCE(?, 999999))
            OR (
              best_score = ?
              AND COALESCE(best_time_sec, 999999) = COALESCE(?, 999999)
              AND updated_at < ?
            )
          )
      `
      )
      .get(
        player.best_score,
        player.best_score,
        player.best_time_sec,
        player.best_score,
        player.best_time_sec,
        player.updated_at
      ) as { rank_num: number };
    return row.rank_num;
  }

  private toProfile(row: PlayerRow): PlayerProfile {
    return {
      id: row.id,
      username: row.username,
      bestScore: row.best_score,
      bestTimeSec: row.best_time_sec,
      bestCombo: row.best_combo,
      bestRelays: row.best_relays,
      bestOutcome: row.best_outcome,
      wins: row.wins,
      totalRuns: row.total_runs,
      rank: this.computeScoreRank(row),
      updatedAt: row.updated_at,
    };
  }

  private findPlayerByDeviceHash(deviceHash: string): PlayerRow | null {
    if (!this.db) {
      return this.memPlayers.get(deviceHash) ?? null;
    }
    const row = this.db
      .prepare(
        `
        SELECT id, username, best_score, best_time_sec, best_combo,
               best_relays, best_outcome, wins, total_runs, updated_at
        FROM players
        WHERE device_hash = ?
      `
      )
      .get(deviceHash) as PlayerRow | undefined;
    return row ?? null;
  }

  private findMemoryPlayerByUsernameLower(lower: string): PlayerRow | null {
    for (const row of this.memPlayers.values()) {
      if (row.username.toLowerCase() === lower) return row;
    }
    return null;
  }

  public getPlayerByDevice(rawToken: unknown): PlayerProfile | null {
    const token = validateDeviceToken(rawToken);
    if (!token) return null;
    const row = this.findPlayerByDeviceHash(hashDeviceToken(token));
    return row ? this.toProfile(row) : null;
  }

  public suggestAvailableUsernames(baseName: string, count = 3): string[] {
    const cleanBase = baseName
      .replace(/[^A-Za-z0-9_-]/g, "")
      .slice(0, Math.max(2, USERNAME_MAX_LEN - 4));
    const root = cleanBase.length >= 2 ? cleanBase : "Ace";
    const candidates = [
      `${root}7`,
      `${root}99`,
      `${root}_X`,
      `${root}24`,
      `${root}88`,
      `Sky${root}`.slice(0, USERNAME_MAX_LEN),
      `${root}360`.slice(0, USERNAME_MAX_LEN),
      `${root}_77`.slice(0, USERNAME_MAX_LEN),
    ];

    const checkStmt = this.db
      ? this.db.prepare("SELECT 1 AS exists_flag FROM players WHERE username_lower = ?")
      : null;
    const available: string[] = [];
    const seen = new Set<string>();

    for (const candidate of candidates) {
      if (available.length >= count) break;
      const lower = candidate.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      const valid = validateUsername(candidate);
      if (!valid.ok) continue;
      const hit = checkStmt ? checkStmt.get(lower) : this.findMemoryPlayerByUsernameLower(lower);
      if (!hit) {
        available.push(valid.normalized);
      }
    }
    return available;
  }

  public checkUsernameAvailability(
    rawUsername: unknown,
    rawToken?: unknown
  ): {
    ok: boolean;
    available: boolean;
    ownedBySelf: boolean;
    normalized: string;
    error?: string;
    suggestions?: string[];
  } {
    const v = validateUsername(rawUsername);
    if (!v.ok) {
      return {
        ok: false,
        available: false,
        ownedBySelf: false,
        normalized: v.normalized,
        error: v.error,
      };
    }

    const token = validateDeviceToken(rawToken);
    const selfRow = token ? this.findPlayerByDeviceHash(hashDeviceToken(token)) : null;

    const existing = this.db
      ? (this.db
          .prepare("SELECT id FROM players WHERE username_lower = ?")
          .get(v.normalized.toLowerCase()) as { id: number } | undefined)
      : (this.findMemoryPlayerByUsernameLower(v.normalized.toLowerCase()) ?? undefined);

    if (!existing) {
      return {
        ok: true,
        available: true,
        ownedBySelf: false,
        normalized: v.normalized,
      };
    }

    if (selfRow && existing.id === selfRow.id) {
      return {
        ok: true,
        available: true,
        ownedBySelf: true,
        normalized: v.normalized,
      };
    }

    return {
      ok: true,
      available: false,
      ownedBySelf: false,
      normalized: v.normalized,
      error: "That username is already taken — pick another.",
      suggestions: this.suggestAvailableUsernames(v.normalized),
    };
  }

  public claimUsername(rawToken: unknown, rawUsername: unknown): ClaimResult {
    const token = validateDeviceToken(rawToken);
    if (!token) {
      return { ok: false, code: "INVALID_DEVICE", error: "Invalid device identifier." };
    }
    const v = validateUsername(rawUsername);
    if (!v.ok) {
      return { ok: false, code: "INVALID", error: v.error };
    }

    const deviceHash = hashDeviceToken(token);
    const lower = v.normalized.toLowerCase();
    const now = Date.now();

    if (!this.db) {
      const selfRow = this.memPlayers.get(deviceHash) ?? null;
      const ownerRow = this.findMemoryPlayerByUsernameLower(lower);
      if (ownerRow && (!selfRow || ownerRow.id !== selfRow.id)) {
        return {
          ok: false,
          code: "TAKEN",
          error: "That username is already taken — pick another.",
          suggestions: this.suggestAvailableUsernames(v.normalized),
        };
      }
      let changed = false;
      if (selfRow) {
        if (selfRow.username !== v.normalized) {
          selfRow.username = v.normalized;
          selfRow.updated_at = now;
          changed = true;
        }
      } else {
        this.memPlayers.set(deviceHash, {
          id: this.nextMemId++,
          username: v.normalized,
          best_score: 0,
          best_time_sec: null,
          best_combo: 1,
          best_relays: 0,
          best_outcome: "none",
          wins: 0,
          total_runs: 0,
          updated_at: now,
        });
        changed = true;
      }
      return {
        ok: true,
        player: this.toProfile(this.memPlayers.get(deviceHash)!),
        changed,
      };
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const selfRow = this.findPlayerByDeviceHash(deviceHash);
      const ownerRow = this.db
        .prepare("SELECT id FROM players WHERE username_lower = ?")
        .get(lower) as { id: number } | undefined;

      if (ownerRow && (!selfRow || ownerRow.id !== selfRow.id)) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          code: "TAKEN",
          error: "That username is already taken — pick another.",
          suggestions: this.suggestAvailableUsernames(v.normalized),
        };
      }

      let changed = false;
      if (selfRow) {
        if (selfRow.username !== v.normalized) {
          this.db
            .prepare(
              "UPDATE players SET username = ?, username_lower = ?, updated_at = ? WHERE id = ?"
            )
            .run(v.normalized, lower, now, selfRow.id);
          changed = true;
        }
      } else {
        this.db
          .prepare(
            `
            INSERT INTO players (
              device_hash, username, username_lower, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?)
          `
          )
          .run(deviceHash, v.normalized, lower, now, now);
        changed = true;
      }

      const updatedRow = this.findPlayerByDeviceHash(deviceHash)!;
      this.db.exec("COMMIT");
      return {
        ok: true,
        player: this.toProfile(updatedRow),
        changed,
      };
    } catch (err) {
      this.db.exec("ROLLBACK");
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) {
        return {
          ok: false,
          code: "TAKEN",
          error: "That username is already taken — pick another.",
          suggestions: this.suggestAvailableUsernames(v.normalized),
        };
      }
      throw err;
    }
  }

  public recordRun(rawToken: unknown, payload: Partial<SubmitRunPayload>): SubmitRunResult {
    const token = validateDeviceToken(rawToken);
    if (!token) {
      return { ok: false, code: "INVALID_DEVICE", error: "Invalid device identifier." };
    }

    const deviceHash = hashDeviceToken(token);
    const score = clampInt(payload.score, 0, 500_000, -1);
    if (score < 0) {
      return { ok: false, code: "INVALID_PAYLOAD", error: "Invalid run score." };
    }
    const mode: PersistedMode = payload.mode === "freeflight" ? "freeflight" : "quest";
    const outcome: PersistedOutcome = payload.outcome === "victory" ? "victory" : "defeat";
    const elapsedSec = Number(clampFloat(payload.elapsedSec, 1, 7200, 1).toFixed(2));
    const relaysClaimed = clampInt(payload.relaysClaimed, 0, 6, 0);
    const coresDestroyed = clampInt(payload.coresDestroyed, 0, 3, 0);
    const maxCombo = clampInt(payload.maxCombo, 1, 99, 1);
    const enemiesDowned = clampInt(payload.enemiesDowned, 0, 500, 0);
    const now = Date.now();

    if (!this.db) {
      let playerRow = this.memPlayers.get(deviceHash) ?? null;
      if (!playerRow && typeof payload.username === "string" && payload.username.trim().length > 0) {
        const v = validateUsername(payload.username);
        if (v.ok && !this.findMemoryPlayerByUsernameLower(v.normalized.toLowerCase())) {
          playerRow = {
            id: this.nextMemId++,
            username: v.normalized,
            best_score: 0,
            best_time_sec: null,
            best_combo: 1,
            best_relays: 0,
            best_outcome: "none",
            wins: 0,
            total_runs: 0,
            updated_at: now,
          };
          this.memPlayers.set(deviceHash, playerRow);
        }
      }
      if (!playerRow) {
        return {
          ok: false,
          code: "NO_PLAYER",
          error: "Set a username first to post to the leaderboard.",
        };
      }
      const isNewBest = score > playerRow.best_score;
      playerRow.best_score = Math.max(playerRow.best_score, score);
      playerRow.best_combo = Math.max(playerRow.best_combo, maxCombo);
      playerRow.best_relays = Math.max(playerRow.best_relays, relaysClaimed);
      playerRow.wins += outcome === "victory" ? 1 : 0;
      playerRow.total_runs += 1;
      playerRow.best_outcome = playerRow.wins > 0 ? "victory" : "defeat";
      if (outcome === "victory") {
        playerRow.best_time_sec =
          playerRow.best_time_sec === null
            ? elapsedSec
            : Math.min(playerRow.best_time_sec, elapsedSec);
      }
      playerRow.updated_at = now;

      const profile = this.toProfile(playerRow);
      const ranked = [...this.memPlayers.values()].filter((p) => p.best_score > 0);
      const above = ranked
        .filter((p) => p.best_score > playerRow!.best_score)
        .sort((a, b) => a.best_score - b.best_score || b.updated_at - a.updated_at)[0];
      return {
        ok: true,
        player: profile,
        rank: profile.rank ?? undefined,
        totalPilots: ranked.length,
        isNewBest,
        pointsToNextRank: above ? Math.max(1, above.best_score - playerRow.best_score) : null,
        nextPilotName: above ? above.username : null,
      };
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      let playerRow = this.findPlayerByDeviceHash(deviceHash);
      if (!playerRow && typeof payload.username === "string" && payload.username.trim().length > 0) {
        const v = validateUsername(payload.username);
        if (v.ok) {
          const lower = v.normalized.toLowerCase();
          const ownerRow = this.db
            .prepare("SELECT id FROM players WHERE username_lower = ?")
            .get(lower) as { id: number } | undefined;
          if (!ownerRow) {
            this.db
              .prepare(
                `
                INSERT INTO players (device_hash, username, username_lower, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?)
              `
              )
              .run(deviceHash, v.normalized, lower, now, now);
            playerRow = this.findPlayerByDeviceHash(deviceHash);
          }
        }
      }

      if (!playerRow) {
        this.db.exec("ROLLBACK");
        return {
          ok: false,
          code: "NO_PLAYER",
          error: "Set a username first to post to the leaderboard.",
        };
      }

      this.db
        .prepare(
          `
          INSERT INTO runs (
            player_id, score, mode, outcome, elapsed_sec,
            relays_claimed, cores_destroyed, max_combo, enemies_downed, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `
        )
        .run(
          playerRow.id,
          score,
          mode,
          outcome,
          elapsedSec,
          relaysClaimed,
          coresDestroyed,
          maxCombo,
          enemiesDowned,
          now
        );

      const isNewBest = score > playerRow.best_score;
      const nextBestScore = Math.max(playerRow.best_score, score);
      const nextBestCombo = Math.max(playerRow.best_combo, maxCombo);
      const nextBestRelays = Math.max(playerRow.best_relays, relaysClaimed);
      const nextWins = playerRow.wins + (outcome === "victory" ? 1 : 0);
      const nextTotalRuns = playerRow.total_runs + 1;
      const nextBestOutcome: "victory" | "defeat" = nextWins > 0 ? "victory" : "defeat";

      let nextBestTime = playerRow.best_time_sec;
      if (outcome === "victory") {
        nextBestTime =
          playerRow.best_time_sec === null
            ? elapsedSec
            : Math.min(playerRow.best_time_sec, elapsedSec);
      }

      this.db
        .prepare(
          `
          UPDATE players
          SET best_score = ?,
              best_time_sec = ?,
              best_combo = ?,
              best_relays = ?,
              best_outcome = ?,
              wins = ?,
              total_runs = ?,
              updated_at = ?
          WHERE id = ?
        `
        )
        .run(
          nextBestScore,
          nextBestTime,
          nextBestCombo,
          nextBestRelays,
          nextBestOutcome,
          nextWins,
          nextTotalRuns,
          now,
          playerRow.id
        );

      const updatedRow = this.findPlayerByDeviceHash(deviceHash)!;
      const profile = this.toProfile(updatedRow);
      const totalRow = this.db
        .prepare("SELECT COUNT(*) AS cnt FROM players WHERE best_score > 0")
        .get() as { cnt: number };

      // Find the next pilot directly above this player so we can show motivating gap!
      const aboveRow = this.db
        .prepare(
          `
          SELECT username, best_score
          FROM players
          WHERE best_score > ?
          ORDER BY best_score ASC, updated_at DESC
          LIMIT 1
        `
        )
        .get(updatedRow.best_score) as { username: string; best_score: number } | undefined;

      this.db.exec("COMMIT");

      return {
        ok: true,
        player: profile,
        rank: profile.rank ?? undefined,
        totalPilots: totalRow.cnt,
        isNewBest,
        pointsToNextRank: aboveRow ? Math.max(1, aboveRow.best_score - updatedRow.best_score) : null,
        nextPilotName: aboveRow ? aboveRow.username : null,
      };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  public getLeaderboard(
    sort: LeaderboardSort = "score",
    limit = 50,
    viewerRawToken?: unknown
  ): LeaderboardSnapshot {
    const safeLimit = clampInt(limit, 1, 100, 50);
    const token = validateDeviceToken(viewerRawToken);
    const viewerRow = token ? this.findPlayerByDeviceHash(hashDeviceToken(token)) : null;

    let rows: PlayerRow[];
    let totalCount: number;

    if (!this.db) {
      const filtered = [...this.memPlayers.values()].filter((p) =>
        sort === "speed" ? p.wins > 0 && p.best_time_sec !== null : p.best_score > 0
      );
      filtered.sort((a, b) => {
        if (sort === "speed") {
          return (
            (a.best_time_sec ?? 999999) - (b.best_time_sec ?? 999999) ||
            b.best_score - a.best_score ||
            a.updated_at - b.updated_at
          );
        }
        return (
          b.best_score - a.best_score ||
          (a.best_time_sec ?? 999999) - (b.best_time_sec ?? 999999) ||
          a.updated_at - b.updated_at
        );
      });
      totalCount = filtered.length;
      rows = filtered.slice(0, safeLimit);
    } else {
      const whereClause =
        sort === "speed" ? "WHERE wins > 0 AND best_time_sec IS NOT NULL" : "WHERE best_score > 0";
      const orderClause =
        sort === "speed"
          ? "ORDER BY best_time_sec ASC, best_score DESC, updated_at ASC"
          : "ORDER BY best_score DESC, COALESCE(best_time_sec, 999999) ASC, updated_at ASC";

      rows = this.db
        .prepare(
          `
        SELECT id, username, best_score, best_time_sec, best_combo,
               best_relays, best_outcome, wins, total_runs, updated_at
        FROM players
        ${whereClause}
        ${orderClause}
        LIMIT ?
      `
        )
        .all(safeLimit) as unknown as PlayerRow[];

      const totalRow = this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM players ${whereClause}`)
        .get() as { cnt: number };
      totalCount = totalRow.cnt;
    }

    const entries: LeaderboardEntry[] = rows.map((row, idx) => ({
      rank: idx + 1,
      username: row.username,
      bestScore: row.best_score,
      bestTimeSec: row.best_time_sec,
      bestCombo: row.best_combo,
      bestRelays: row.best_relays,
      bestOutcome: row.best_outcome,
      wins: row.wins,
      totalRuns: row.total_runs,
      updatedAt: row.updated_at,
      isMe: viewerRow ? row.id === viewerRow.id : false,
    }));

    return {
      sort,
      entries,
      totalPilots: totalCount,
      viewer: viewerRow ? this.toProfile(viewerRow) : null,
      updatedAt: Date.now(),
    };
  }
}
