import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import type { DatabaseSync as NodeDatabaseSync } from "node:sqlite";
import { createClient, type Client as LibsqlClient, type InValue } from "@libsql/client/http";

export type LeaderboardSort = "score" | "speed";
export type PersistedOutcome = "victory" | "defeat";
export type PersistedMode = "quest" | "freeflight";
export type StorageMode = "turso" | "sqlite-test" | "unconfigured";

export class DatabaseConfigError extends Error {
  public readonly code = "DB_NOT_CONFIGURED" as const;

  constructor(message: string) {
    super(message);
    this.name = "DatabaseConfigError";
  }
}

export class DatabaseUnavailableError extends Error {
  public readonly code = "DB_UNAVAILABLE" as const;

  constructor(message: string) {
    super(message);
    this.name = "DatabaseUnavailableError";
  }
}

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
  code?: "INVALID" | "TAKEN" | "INVALID_DEVICE" | "DB_NOT_CONFIGURED" | "DB_UNAVAILABLE";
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
  code?: "NO_PLAYER" | "INVALID_DEVICE" | "INVALID_PAYLOAD" | "DB_NOT_CONFIGURED" | "DB_UNAVAILABLE";
  error?: string;
  player?: PlayerProfile;
  rank?: number;
  totalPilots?: number;
  isNewBest?: boolean;
  pointsToNextRank?: number | null;
  nextPilotName?: string | null;
}

export interface SyncProgressPayload {
  score: number;
  mode?: PersistedMode;
  relaysClaimed?: number;
  maxCombo?: number;
  username?: string;
}

export interface SyncProgressResult {
  ok: boolean;
  code?: "NO_PLAYER" | "INVALID_DEVICE" | "INVALID_PAYLOAD" | "DB_NOT_CONFIGURED" | "DB_UNAVAILABLE";
  error?: string;
  improved?: boolean;
  player?: PlayerProfile;
  rank?: number;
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

type SqlArg = string | number | null;

interface SqlTx {
  queryOne(sql: string, args?: SqlArg[]): Promise<Record<string, unknown> | null>;
  queryAll(sql: string, args?: SqlArg[]): Promise<Record<string, unknown>[]>;
  run(sql: string, args?: SqlArg[]): Promise<{ lastInsertRowid: number }>;
}

interface SqlDriver extends SqlTx {
  readonly kind: "turso" | "sqlite-test";
  initSchema(statements: string[]): Promise<void>;
  transaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T>;
  close(): void;
}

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

export function normalizeTursoUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const normalized = trimmed.startsWith("libsql://")
    ? `https://${trimmed.slice("libsql://".length)}`
    : trimmed;
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol === "https:") {
      return parsed.toString().replace(/\/+$/, "");
    }
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return parsed.toString().replace(/\/+$/, "");
    }
    return null;
  } catch {
    return null;
  }
}

function isLocalhostUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return msg.includes("UNIQUE") || msg.includes("SQLITE_CONSTRAINT");
}

function toUnavailableError(err: unknown): DatabaseUnavailableError {
  if (err instanceof DatabaseUnavailableError) return err;
  const raw = err instanceof Error ? `${err.name} ${err.message}` : String(err ?? "");
  const lower = raw.toLowerCase();
  if (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("unauthorized") ||
    lower.includes("forbidden") ||
    lower.includes("jwt")
  ) {
    return new DatabaseUnavailableError(
      "Global leaderboard database rejected authentication. Verify TURSO_AUTH_TOKEN in your deployment settings."
    );
  }
  if (lower.includes("abort") || lower.includes("timeout") || lower.includes("timed out")) {
    return new DatabaseUnavailableError(
      "Global leaderboard database timed out. Please try again in a moment."
    );
  }
  return new DatabaseUnavailableError(
    "Global leaderboard database is temporarily unreachable. Please try again in a moment."
  );
}

const TURSO_FETCH_TIMEOUT_MS = 10_000;

function fetchWithTimeout(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TURSO_FETCH_TIMEOUT_MS);
  const existingSignal = init?.signal;
  if (existingSignal) {
    if (existingSignal.aborted) {
      controller.abort();
    } else {
      existingSignal.addEventListener("abort", () => controller.abort(), { once: true });
    }
  }
  return fetch(input, { ...init, signal: controller.signal }).finally(() => {
    clearTimeout(timer);
  });
}

function createTursoDriver(url: string, authToken?: string): SqlDriver {
  const client: LibsqlClient = createClient({
    url,
    authToken: authToken?.trim() || undefined,
    fetch: fetchWithTimeout as unknown as typeof fetch,
  });

  const toRecord = (row: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = typeof v === "bigint" ? Number(v) : v;
    }
    return out;
  };

  const runGuarded = async <T>(op: () => Promise<T>): Promise<T> => {
    try {
      return await op();
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw err;
      }
      throw toUnavailableError(err);
    }
  };

  const wrapExecutor = (exec: Pick<LibsqlClient, "execute">): SqlTx => ({
    async queryOne(sql: string, args: SqlArg[] = []) {
      const res = await runGuarded(() => exec.execute({ sql, args: args as InValue[] }));
      if (!res.rows || res.rows.length === 0) return null;
      return toRecord(res.rows[0] as unknown as Record<string, unknown>);
    },
    async queryAll(sql: string, args: SqlArg[] = []) {
      const res = await runGuarded(() => exec.execute({ sql, args: args as InValue[] }));
      return (res.rows ?? []).map((r) => toRecord(r as unknown as Record<string, unknown>));
    },
    async run(sql: string, args: SqlArg[] = []) {
      const res = await runGuarded(() => exec.execute({ sql, args: args as InValue[] }));
      return {
        lastInsertRowid: res.lastInsertRowid !== undefined ? Number(res.lastInsertRowid) : 0,
      };
    },
  });

  const rootExec = wrapExecutor(client);

  return {
    kind: "turso",
    ...rootExec,
    async initSchema(statements: string[]) {
      await runGuarded(() =>
        client.batch(
          statements.map((sql) => ({ sql, args: [] })),
          "write"
        )
      );
    },
    async transaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T> {
      const tx = await runGuarded(() => client.transaction("write"));
      try {
        const result = await fn(wrapExecutor(tx));
        await runGuarded(() => tx.commit());
        return result;
      } catch (err) {
        try {
          await tx.rollback();
        } catch {
          // Ignore secondary rollback errors
        }
        if (
          err instanceof DatabaseConfigError ||
          err instanceof DatabaseUnavailableError ||
          isUniqueConstraintError(err)
        ) {
          throw err;
        }
        throw toUnavailableError(err);
      } finally {
        tx.close();
      }
    },
    close() {
      client.close();
    },
  };
}

/**
 * In-memory SQLite driver used exclusively when unit tests pass `":memory:"`.
 * Never used as a runtime fallback.
 */
function createTestSqliteDriver(db: NodeDatabaseSync): SqlDriver {
  const txImpl: SqlTx = {
    async queryOne(sql: string, args: SqlArg[] = []) {
      const row = db.prepare(sql).get(...args) as Record<string, unknown> | undefined;
      return row ?? null;
    },
    async queryAll(sql: string, args: SqlArg[] = []) {
      return db.prepare(sql).all(...args) as unknown as Record<string, unknown>[];
    },
    async run(sql: string, args: SqlArg[] = []) {
      const res = db.prepare(sql).run(...args);
      return { lastInsertRowid: Number(res.lastInsertRowid ?? 0) };
    },
  };

  return {
    kind: "sqlite-test",
    ...txImpl,
    async initSchema(statements: string[]) {
      db.exec("PRAGMA foreign_keys = ON;");
      for (const stmt of statements) {
        db.exec(stmt);
      }
    },
    async transaction<T>(fn: (tx: SqlTx) => Promise<T>): Promise<T> {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(txImpl);
        db.exec("COMMIT");
        return result;
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Ignore rollback error if transaction already ended
        }
        throw err;
      }
    },
    close() {
      db.close();
    },
  };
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

function parsePlayerRow(raw: Record<string, unknown> | null): PlayerRow | null {
  if (!raw) return null;
  return {
    id: Number(raw.id),
    username: String(raw.username),
    best_score: Number(raw.best_score ?? 0),
    best_time_sec:
      raw.best_time_sec === null || raw.best_time_sec === undefined
        ? null
        : Number(raw.best_time_sec),
    best_combo: Number(raw.best_combo ?? 1),
    best_relays: Number(raw.best_relays ?? 0),
    best_outcome:
      raw.best_outcome === "victory" || raw.best_outcome === "defeat"
        ? raw.best_outcome
        : "none",
    wins: Number(raw.wins ?? 0),
    total_runs: Number(raw.total_runs ?? 0),
    updated_at: Number(raw.updated_at ?? 0),
  };
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS players (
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
  )`,
  `CREATE TABLE IF NOT EXISTS runs (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_players_rank_score
    ON players (best_score DESC, COALESCE(best_time_sec, 999999) ASC, updated_at ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_players_rank_speed
    ON players (wins DESC, COALESCE(best_time_sec, 999999) ASC, best_score DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_runs_player_time
    ON runs (player_id, created_at DESC)`,
];

export interface SunwingDatabaseOptions {
  tursoUrl?: string;
  tursoAuthToken?: string;
}

export class SunwingDatabase {
  public readonly storageMode: StorageMode;
  private readonly driver: SqlDriver | null;
  private readonly configError: DatabaseConfigError | null = null;
  private readyPromise: Promise<void> | null = null;

  constructor(locationOrOptions?: string | SunwingDatabaseOptions) {
    // Allow explicit ":memory:" ONLY for deterministic unit tests
    if (locationOrOptions === ":memory:") {
      const DatabaseSyncCtor = loadSqliteCtor();
      if (!DatabaseSyncCtor) {
        this.driver = null;
        this.storageMode = "unconfigured";
        this.configError = new DatabaseConfigError(
          "In-memory SQLite test runtime is not available in this Node version."
        );
        return;
      }
      this.driver = createTestSqliteDriver(new DatabaseSyncCtor(":memory:"));
      this.storageMode = "sqlite-test";
      return;
    }

    const opts: SunwingDatabaseOptions =
      typeof locationOrOptions === "string"
        ? { tursoUrl: locationOrOptions }
        : (locationOrOptions ?? {});

    const rawUrl = (opts.tursoUrl ?? process.env.TURSO_DATABASE_URL ?? "").trim();
    const rawToken = (opts.tursoAuthToken ?? process.env.TURSO_AUTH_TOKEN ?? "").trim();

    if (!rawUrl) {
      this.driver = null;
      this.storageMode = "unconfigured";
      this.configError = new DatabaseConfigError(
        "Global leaderboard database is not connected yet. Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in your deployment environment variables."
      );
      return;
    }

    const normalizedUrl = normalizeTursoUrl(rawUrl);
    if (!normalizedUrl) {
      this.driver = null;
      this.storageMode = "unconfigured";
      this.configError = new DatabaseConfigError(
        "TURSO_DATABASE_URL is invalid. Use your Turso libsql:// or https:// database URL."
      );
      return;
    }

    if (!isLocalhostUrl(normalizedUrl) && !rawToken) {
      this.driver = null;
      this.storageMode = "unconfigured";
      this.configError = new DatabaseConfigError(
        "TURSO_AUTH_TOKEN is missing. Add your Turso auth token in your deployment environment variables."
      );
      return;
    }

    this.driver = createTursoDriver(normalizedUrl, rawToken || undefined);
    this.storageMode = "turso";
  }

  private requireDriver(): SqlDriver {
    if (!this.driver) {
      throw (
        this.configError ??
        new DatabaseConfigError(
          "Global leaderboard database is not connected yet. Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in your deployment environment variables."
        )
      );
    }
    return this.driver;
  }

  public async ensureReady(): Promise<void> {
    const driver = this.requireDriver();
    if (!this.readyPromise) {
      this.readyPromise = driver.initSchema(SCHEMA_STATEMENTS).catch((err) => {
        // Reset so subsequent requests retry after transient cold-start or outage
        this.readyPromise = null;
        throw err;
      });
    }
    await this.readyPromise;
  }

  public close(): void {
    this.driver?.close();
  }

  private async computeScoreRank(player: PlayerRow, tx?: SqlTx): Promise<number | null> {
    if (player.best_score <= 0) return null;
    const exec = tx ?? this.requireDriver();
    const row = await exec.queryOne(
      `SELECT COUNT(*) + 1 AS rank_num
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
         )`,
      [
        player.best_score,
        player.best_score,
        player.best_time_sec,
        player.best_score,
        player.best_time_sec,
        player.updated_at,
      ]
    );
    return Number(row?.rank_num ?? 1);
  }

  private async toProfile(row: PlayerRow, tx?: SqlTx): Promise<PlayerProfile> {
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
      rank: await this.computeScoreRank(row, tx),
      updatedAt: row.updated_at,
    };
  }

  private async findPlayerByDeviceHash(deviceHash: string, tx?: SqlTx): Promise<PlayerRow | null> {
    const exec = tx ?? this.requireDriver();
    const raw = await exec.queryOne(
      `SELECT id, username, best_score, best_time_sec, best_combo,
              best_relays, best_outcome, wins, total_runs, updated_at
       FROM players
       WHERE device_hash = ?`,
      [deviceHash]
    );
    return parsePlayerRow(raw);
  }

  public async getPlayerByDevice(rawToken: unknown): Promise<PlayerProfile | null> {
    await this.ensureReady();
    const token = validateDeviceToken(rawToken);
    if (!token) return null;
    const row = await this.findPlayerByDeviceHash(hashDeviceToken(token));
    return row ? this.toProfile(row) : null;
  }

  public async suggestAvailableUsernames(baseName: string, count = 3): Promise<string[]> {
    await this.ensureReady();
    const driver = this.requireDriver();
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

    const validCandidates: Array<{ normalized: string; lower: string }> = [];
    const seen = new Set<string>();
    for (const candidate of candidates) {
      const lower = candidate.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      const valid = validateUsername(candidate);
      if (valid.ok) {
        validCandidates.push({ normalized: valid.normalized, lower });
      }
    }
    if (validCandidates.length === 0) return [];

    const placeholders = validCandidates.map(() => "?").join(", ");
    const rows = await driver.queryAll(
      `SELECT username_lower FROM players WHERE username_lower IN (${placeholders})`,
      validCandidates.map((c) => c.lower)
    );
    const taken = new Set<string>();
    for (const r of rows) {
      if (typeof r.username_lower === "string") taken.add(r.username_lower);
    }

    const available: string[] = [];
    for (const c of validCandidates) {
      if (available.length >= count) break;
      if (!taken.has(c.lower)) {
        available.push(c.normalized);
      }
    }
    return available;
  }

  public async checkUsernameAvailability(
    rawUsername: unknown,
    rawToken?: unknown
  ): Promise<{
    ok: boolean;
    available: boolean;
    ownedBySelf: boolean;
    normalized: string;
    error?: string;
    suggestions?: string[];
  }> {
    await this.ensureReady();
    const driver = this.requireDriver();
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
    const selfRow = token ? await this.findPlayerByDeviceHash(hashDeviceToken(token)) : null;

    const existing = await driver.queryOne(
      "SELECT id FROM players WHERE username_lower = ?",
      [v.normalized.toLowerCase()]
    );

    if (!existing) {
      return {
        ok: true,
        available: true,
        ownedBySelf: false,
        normalized: v.normalized,
      };
    }

    if (selfRow && Number(existing.id) === selfRow.id) {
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
      suggestions: await this.suggestAvailableUsernames(v.normalized),
    };
  }

  public async claimUsername(rawToken: unknown, rawUsername: unknown): Promise<ClaimResult> {
    await this.ensureReady();
    const driver = this.requireDriver();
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

    try {
      const txResult = await driver.transaction(async (tx) => {
        const selfRow = await this.findPlayerByDeviceHash(deviceHash, tx);
        const ownerRow = await tx.queryOne("SELECT id FROM players WHERE username_lower = ?", [
          lower,
        ]);

        if (ownerRow && (!selfRow || Number(ownerRow.id) !== selfRow.id)) {
          return { taken: true as const };
        }

        let changed = false;
        if (selfRow) {
          if (selfRow.username !== v.normalized) {
            await tx.run(
              "UPDATE players SET username = ?, username_lower = ?, updated_at = ? WHERE id = ?",
              [v.normalized, lower, now, selfRow.id]
            );
            changed = true;
          }
        } else {
          await tx.run(
            `INSERT INTO players (
              device_hash, username, username_lower, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?)`,
            [deviceHash, v.normalized, lower, now, now]
          );
          changed = true;
        }

        const updatedRow = (await this.findPlayerByDeviceHash(deviceHash, tx))!;
        const profile = await this.toProfile(updatedRow, tx);
        return { taken: false as const, player: profile, changed };
      });

      if (txResult.taken) {
        return {
          ok: false,
          code: "TAKEN",
          error: "That username is already taken — pick another.",
          suggestions: await this.suggestAvailableUsernames(v.normalized),
        };
      }

      return {
        ok: true,
        player: txResult.player,
        changed: txResult.changed,
      };
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return {
          ok: false,
          code: "TAKEN",
          error: "That username is already taken — pick another.",
          suggestions: await this.suggestAvailableUsernames(v.normalized),
        };
      }
      throw err;
    }
  }

  public async recordRun(
    rawToken: unknown,
    payload: Partial<SubmitRunPayload>
  ): Promise<SubmitRunResult> {
    await this.ensureReady();
    const driver = this.requireDriver();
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

    return driver.transaction(async (tx) => {
      let playerRow = await this.findPlayerByDeviceHash(deviceHash, tx);
      if (!playerRow && typeof payload.username === "string" && payload.username.trim().length > 0) {
        const v = validateUsername(payload.username);
        if (v.ok) {
          const lower = v.normalized.toLowerCase();
          const ownerRow = await tx.queryOne("SELECT id FROM players WHERE username_lower = ?", [
            lower,
          ]);
          if (!ownerRow) {
            await tx.run(
              `INSERT INTO players (device_hash, username, username_lower, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?)`,
              [deviceHash, v.normalized, lower, now, now]
            );
            playerRow = await this.findPlayerByDeviceHash(deviceHash, tx);
          }
        }
      }

      if (!playerRow) {
        return {
          ok: false,
          code: "NO_PLAYER" as const,
          error: "Set a username first to post to the leaderboard.",
        };
      }

      await tx.run(
        `INSERT INTO runs (
          player_id, score, mode, outcome, elapsed_sec,
          relays_claimed, cores_destroyed, max_combo, enemies_downed, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          playerRow.id,
          score,
          mode,
          outcome,
          elapsedSec,
          relaysClaimed,
          coresDestroyed,
          maxCombo,
          enemiesDowned,
          now,
        ]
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

      await tx.run(
        `UPDATE players
         SET best_score = ?,
             best_time_sec = ?,
             best_combo = ?,
             best_relays = ?,
             best_outcome = ?,
             wins = ?,
             total_runs = ?,
             updated_at = ?
         WHERE id = ?`,
        [
          nextBestScore,
          nextBestTime,
          nextBestCombo,
          nextBestRelays,
          nextBestOutcome,
          nextWins,
          nextTotalRuns,
          now,
          playerRow.id,
        ]
      );

      const updatedRow = (await this.findPlayerByDeviceHash(deviceHash, tx))!;
      const profile = await this.toProfile(updatedRow, tx);
      const totalRow = await tx.queryOne("SELECT COUNT(*) AS cnt FROM players WHERE best_score > 0");
      const aboveRow = await tx.queryOne(
        `SELECT username, best_score
         FROM players
         WHERE best_score > ?
         ORDER BY best_score ASC, updated_at DESC
         LIMIT 1`,
        [updatedRow.best_score]
      );

      return {
        ok: true,
        player: profile,
        rank: profile.rank ?? undefined,
        totalPilots: Number(totalRow?.cnt ?? 0),
        isNewBest,
        pointsToNextRank: aboveRow
          ? Math.max(1, Number(aboveRow.best_score) - updatedRow.best_score)
          : null,
        nextPilotName: aboveRow ? String(aboveRow.username) : null,
      };
    });
  }

  /**
   * Saves in-flight Quest progress checkpoints (highest score, relays, combo) so active
   * players appear live on the global leaderboard and never lose points on pause/restart/exit.
   * Never inflates `total_runs`, `wins`, or `best_time_sec`.
   */
  public async recordProgress(
    rawToken: unknown,
    payload: Partial<SyncProgressPayload>
  ): Promise<SyncProgressResult> {
    await this.ensureReady();
    const driver = this.requireDriver();
    const token = validateDeviceToken(rawToken);
    if (!token) {
      return { ok: false, code: "INVALID_DEVICE", error: "Invalid device identifier." };
    }

    const score = clampInt(payload.score, 0, 500_000, -1);
    if (score < 0) {
      return { ok: false, code: "INVALID_PAYLOAD", error: "Invalid score progress." };
    }
    const mode: PersistedMode = payload.mode === "freeflight" ? "freeflight" : "quest";
    if (mode !== "quest") {
      return { ok: true, improved: false };
    }

    const deviceHash = hashDeviceToken(token);
    const relaysClaimed = clampInt(payload.relaysClaimed, 0, 6, 0);
    const maxCombo = clampInt(payload.maxCombo, 1, 99, 1);
    const now = Date.now();

    return driver.transaction(async (tx) => {
      let playerRow = await this.findPlayerByDeviceHash(deviceHash, tx);
      if (!playerRow && typeof payload.username === "string" && payload.username.trim().length > 0) {
        const v = validateUsername(payload.username);
        if (v.ok) {
          const lower = v.normalized.toLowerCase();
          const ownerRow = await tx.queryOne("SELECT id FROM players WHERE username_lower = ?", [
            lower,
          ]);
          if (!ownerRow) {
            await tx.run(
              `INSERT INTO players (device_hash, username, username_lower, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?)`,
              [deviceHash, v.normalized, lower, now, now]
            );
            playerRow = await this.findPlayerByDeviceHash(deviceHash, tx);
          }
        }
      }

      if (!playerRow) {
        return {
          ok: false,
          code: "NO_PLAYER" as const,
          error: "Set a username first to post to the leaderboard.",
        };
      }

      const nextBestScore = Math.max(playerRow.best_score, score);
      const nextBestCombo = Math.max(playerRow.best_combo, maxCombo);
      const nextBestRelays = Math.max(playerRow.best_relays, relaysClaimed);
      const improved =
        nextBestScore > playerRow.best_score ||
        nextBestCombo > playerRow.best_combo ||
        nextBestRelays > playerRow.best_relays;

      if (improved) {
        await tx.run(
          `UPDATE players
           SET best_score = ?,
               best_combo = ?,
               best_relays = ?,
               updated_at = ?
           WHERE id = ?`,
          [nextBestScore, nextBestCombo, nextBestRelays, now, playerRow.id]
        );
      }

      const updatedRow = (await this.findPlayerByDeviceHash(deviceHash, tx))!;
      const profile = await this.toProfile(updatedRow, tx);
      return {
        ok: true,
        improved,
        player: profile,
        rank: profile.rank ?? undefined,
      };
    });
  }

  public async getLeaderboard(
    sort: LeaderboardSort = "score",
    limit = 50,
    viewerRawToken?: unknown
  ): Promise<LeaderboardSnapshot> {
    await this.ensureReady();
    const driver = this.requireDriver();
    const safeLimit = clampInt(limit, 1, 100, 50);
    const token = validateDeviceToken(viewerRawToken);
    const viewerRow = token ? await this.findPlayerByDeviceHash(hashDeviceToken(token)) : null;

    const whereClause =
      sort === "speed" ? "WHERE wins > 0 AND best_time_sec IS NOT NULL" : "";
    const orderClause =
      sort === "speed"
        ? "ORDER BY best_time_sec ASC, best_score DESC, updated_at ASC"
        : "ORDER BY best_score DESC, COALESCE(best_time_sec, 999999) ASC, updated_at ASC";

    const [rawRows, totalRow] = await Promise.all([
      driver.queryAll(
        `SELECT id, username, best_score, best_time_sec, best_combo,
                best_relays, best_outcome, wins, total_runs, updated_at
         FROM players
         ${whereClause}
         ${orderClause}
         LIMIT ?`,
        [safeLimit]
      ),
      driver.queryOne(`SELECT COUNT(*) AS cnt FROM players ${whereClause}`),
    ]);

    const rows = rawRows.map((r) => parsePlayerRow(r)!).filter(Boolean);
    const totalCount = Number(totalRow?.cnt ?? 0);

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
      viewer: viewerRow ? await this.toProfile(viewerRow) : null,
      updatedAt: Date.now(),
    };
  }
}
