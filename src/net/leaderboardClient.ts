import type { RunSummary } from "../game/types";

export type LeaderboardSort = "score" | "speed";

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

export type ServiceErrorCode = "OFFLINE" | "DB_NOT_CONFIGURED" | "DB_UNAVAILABLE" | "NETWORK_ERROR";

export const OFFLINE_ERROR_MESSAGE =
  "You're offline. Check your connection now, or play offline — your Quest scores will be saved in an offline queue and auto-synced when you reconnect.";

export function isBrowserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function classifyRequestFailure(
  err: unknown,
  offline: boolean
): { code: ServiceErrorCode; error: string } {
  if (offline) {
    return { code: "OFFLINE", error: OFFLINE_ERROR_MESSAGE };
  }
  const isTimeout =
    err instanceof Error &&
    (err.name === "AbortError" || err.message.toLowerCase().includes("abort"));
  if (isTimeout) {
    return {
      code: "NETWORK_ERROR",
      error:
        "Connection to the leaderboard server timed out. Check your connection, or play unranked (your game won't be saved).",
    };
  }
  return {
    code: "NETWORK_ERROR",
    error:
      "Can't connect to the leaderboard server right now. Check your connection, or play unranked (your game won't be saved).",
  };
}

export interface CheckUsernameResponse {
  ok: boolean;
  code?: ServiceErrorCode;
  available: boolean;
  ownedBySelf: boolean;
  normalized: string;
  error?: string;
  suggestions?: string[];
}

export interface ClaimResponse {
  ok: boolean;
  code?: "INVALID" | "TAKEN" | "INVALID_DEVICE" | ServiceErrorCode;
  error?: string;
  suggestions?: string[];
  player?: PlayerProfile;
  changed?: boolean;
}

export interface SubmitRunResponse {
  ok: boolean;
  code?: "NO_PLAYER" | "INVALID_DEVICE" | "INVALID_PAYLOAD" | ServiceErrorCode;
  error?: string;
  player?: PlayerProfile;
  rank?: number;
  totalPilots?: number;
  isNewBest?: boolean;
  pointsToNextRank?: number | null;
  nextPilotName?: string | null;
}

export type FetchMeResult =
  | { ok: true; player: PlayerProfile | null }
  | { ok: false; code: ServiceErrorCode; error: string };

export type FetchLeaderboardResult =
  | { ok: true; snapshot: LeaderboardSnapshot }
  | { ok: false; code: ServiceErrorCode; error: string };

export interface RealtimeLeaderboardEvent {
  type: "leaderboard:init" | "leaderboard:update";
  event?: "run" | "rename";
  pilot?: string;
  score?: number | null;
  rank?: number | null;
  isNewBest?: boolean;
  boards: {
    score: LeaderboardSnapshot;
    speed: LeaderboardSnapshot;
  };
  sentAt: number;
}

const DEVICE_STORAGE_KEY = "sunwing_device_id_v1";
const USERNAME_STORAGE_KEY = "sunwing_username_v1";

const CALLSIGN_PREFIXES = [
  "Solar",
  "Gold",
  "Sky",
  "Cloud",
  "Wind",
  "Dawn",
  "Apex",
  "Aether",
  "Crest",
  "Sun",
  "Glide",
  "Storm",
];

const CALLSIGN_SUFFIXES = [
  "Wing",
  "Hawk",
  "Falcon",
  "Ace",
  "Drifter",
  "Kite",
  "Swift",
  "Strider",
  "Talon",
  "Runner",
  "Plume",
  "Gale",
];

export function generateFunCallsign(): string {
  const pre = CALLSIGN_PREFIXES[Math.floor(Math.random() * CALLSIGN_PREFIXES.length)];
  const suf = CALLSIGN_SUFFIXES[Math.floor(Math.random() * CALLSIGN_SUFFIXES.length)];
  const num = Math.floor(10 + Math.random() * 89);
  return `${pre}${suf}${num}`.slice(0, 18);
}

function createDeviceToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    const u1 = crypto.randomUUID().replace(/-/g, "");
    const u2 = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    return `sw_${u1}${u2}`;
  }
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let out = "sw_";
  for (let i = 0; i < 40; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function getOrCreateDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(DEVICE_STORAGE_KEY);
    if (existing && /^[A-Za-z0-9_-]{16,128}$/.test(existing)) {
      return existing;
    }
    const created = createDeviceToken();
    window.localStorage.setItem(DEVICE_STORAGE_KEY, created);
    return created;
  } catch {
    return createDeviceToken();
  }
}

async function safeParseJson<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function extractServiceCode(code: unknown): ServiceErrorCode {
  if (code === "OFFLINE") return "OFFLINE";
  if (code === "DB_NOT_CONFIGURED") return "DB_NOT_CONFIGURED";
  if (code === "DB_UNAVAILABLE") return "DB_UNAVAILABLE";
  return "DB_UNAVAILABLE";
}

export class LeaderboardClient {
  private readonly deviceId: string;
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private pollTimer: number | null = null;
  private reconnectAttempt = 0;
  private wsEverOpened = false;
  private closed = false;
  private onRealtimeEvent: ((ev: RealtimeLeaderboardEvent) => void) | null = null;
  private onConnectionChange: ((connected: boolean) => void) | null = null;
  private onRealtimeError: ((code: ServiceErrorCode, error: string) => void) | null = null;

  constructor() {
    this.deviceId = getOrCreateDeviceId();
  }

  public getCachedUsername(): string | null {
    try {
      const raw = window.localStorage.getItem(USERNAME_STORAGE_KEY);
      if (!raw) return null;
      const trimmed = raw.trim();
      return trimmed.length >= 2 && trimmed.length <= 18 ? trimmed : null;
    } catch {
      return null;
    }
  }

  public setCachedUsername(username: string): void {
    try {
      const trimmed = username.trim();
      if (trimmed.length >= 2 && trimmed.length <= 18) {
        window.localStorage.setItem(USERNAME_STORAGE_KEY, trimmed);
      }
    } catch {
      // Ignore restricted storage contexts
    }
  }

  private headers(withJson = false): Record<string, string> {
    const h: Record<string, string> = {
      "X-Device-Id": this.deviceId,
    };
    if (withJson) {
      h["Content-Type"] = "application/json";
    }
    return h;
  }

  private async fetchWithTimeout(
    input: string,
    init: RequestInit,
    timeoutMs = 8000
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(input, { ...init, signal: controller.signal });
    } finally {
      window.clearTimeout(timer);
    }
  }

  public async fetchMeResult(): Promise<FetchMeResult> {
    if (isBrowserOffline()) {
      return { ok: false, code: "OFFLINE", error: OFFLINE_ERROR_MESSAGE };
    }
    try {
      const res = await this.fetchWithTimeout("/api/player/me", {
        headers: this.headers(),
        credentials: "same-origin",
      });
      const data = await safeParseJson<{
        ok?: boolean;
        player?: PlayerProfile | null;
        code?: string;
        error?: string;
      }>(res);
      if (!res.ok) {
        return {
          ok: false,
          code: extractServiceCode(data?.code),
          error:
            data?.error ||
            `Leaderboard server returned HTTP ${res.status}. Please try again in a moment.`,
        };
      }
      return { ok: true, player: data?.player ?? null };
    } catch (err) {
      const classified = classifyRequestFailure(err, isBrowserOffline());
      return { ok: false, ...classified };
    }
  }

  public async checkUsername(username: string): Promise<CheckUsernameResponse> {
    if (isBrowserOffline()) {
      return {
        ok: false,
        code: "OFFLINE",
        available: false,
        ownedBySelf: false,
        normalized: username.trim(),
        error: OFFLINE_ERROR_MESSAGE,
      };
    }
    try {
      const res = await this.fetchWithTimeout(
        `/api/player/check?username=${encodeURIComponent(username)}`,
        {
          headers: this.headers(),
          credentials: "same-origin",
        }
      );
      const data = await safeParseJson<CheckUsernameResponse>(res);
      if (!res.ok || !data) {
        return {
          ok: false,
          code: extractServiceCode(data?.code),
          available: false,
          ownedBySelf: false,
          normalized: username.trim(),
          error:
            data?.error ||
            `Leaderboard server returned HTTP ${res.status}. Check your connection or play unranked.`,
        };
      }
      return data;
    } catch (err) {
      const classified = classifyRequestFailure(err, isBrowserOffline());
      return {
        ok: false,
        code: classified.code,
        available: false,
        ownedBySelf: false,
        normalized: username.trim(),
        error: classified.error,
      };
    }
  }

  public async claimUsername(username: string): Promise<ClaimResponse> {
    if (isBrowserOffline()) {
      return {
        ok: false,
        code: "OFFLINE",
        error: OFFLINE_ERROR_MESSAGE,
      };
    }
    try {
      const res = await this.fetchWithTimeout("/api/player/claim", {
        method: "POST",
        headers: this.headers(true),
        credentials: "same-origin",
        body: JSON.stringify({ username }),
      });
      const data = await safeParseJson<ClaimResponse>(res);
      if (!data) {
        return {
          ok: false,
          code: "DB_UNAVAILABLE",
          error: `Leaderboard server returned HTTP ${res.status}. Check your connection or play unranked.`,
        };
      }
      if (data.ok && data.player?.username) {
        this.setCachedUsername(data.player.username);
      }
      return data;
    } catch (err) {
      const classified = classifyRequestFailure(err, isBrowserOffline());
      return {
        ok: false,
        code: classified.code,
        error: classified.error,
      };
    }
  }

  public async submitRun(summary: RunSummary, username?: string | null): Promise<SubmitRunResponse> {
    if (isBrowserOffline()) {
      return {
        ok: false,
        code: "OFFLINE",
        error: "You're offline — score queued locally and will auto-sync to the leaderboard when you reconnect.",
      };
    }
    const resolvedUsername = username?.trim() || this.getCachedUsername() || undefined;
    try {
      const res = await this.fetchWithTimeout("/api/runs", {
        method: "POST",
        headers: this.headers(true),
        credentials: "same-origin",
        body: JSON.stringify({
          score: Math.round(summary.score),
          mode: summary.mode,
          outcome: summary.outcome === "victory" ? "victory" : "defeat",
          elapsedSec: summary.elapsedSec,
          relaysClaimed: summary.relaysClaimed,
          coresDestroyed: summary.coresDestroyed,
          maxCombo: summary.maxCombo,
          enemiesDowned: summary.enemiesDowned,
          username: resolvedUsername,
        }),
      });
      const data = await safeParseJson<SubmitRunResponse>(res);
      if (!data) {
        return {
          ok: false,
          code: "DB_UNAVAILABLE",
          error: `Leaderboard server returned HTTP ${res.status} while saving your score.`,
        };
      }
      return data;
    } catch (err) {
      const classified = classifyRequestFailure(err, isBrowserOffline());
      return {
        ok: false,
        code: classified.code,
        error: classified.error,
      };
    }
  }

  public async syncProgress(
    progress: {
      score: number;
      mode: "quest" | "freeflight";
      relaysClaimed: number;
      maxCombo: number;
    },
    username?: string | null,
    options?: { keepalive?: boolean }
  ): Promise<{ ok: boolean; code?: string; improved?: boolean; player?: PlayerProfile; rank?: number }> {
    if (isBrowserOffline()) {
      return { ok: false, code: "OFFLINE" };
    }
    const resolvedUsername = username?.trim() || this.getCachedUsername() || undefined;
    const body = JSON.stringify({
      score: Math.round(progress.score),
      mode: progress.mode,
      relaysClaimed: progress.relaysClaimed,
      maxCombo: progress.maxCombo,
      username: resolvedUsername,
    });
    try {
      const init: RequestInit = {
        method: "POST",
        headers: this.headers(true),
        credentials: "same-origin",
        body,
        keepalive: Boolean(options?.keepalive),
      };
      const res = options?.keepalive
        ? await fetch("/api/runs/progress", init)
        : await this.fetchWithTimeout("/api/runs/progress", init, 6000);
      const data = await safeParseJson<{
        ok?: boolean;
        code?: string;
        improved?: boolean;
        player?: PlayerProfile;
        rank?: number;
      }>(res);
      if (!res.ok || !data?.ok) {
        return {
          ok: false,
          code: data?.code || (res.status >= 500 ? "DB_UNAVAILABLE" : "NETWORK_ERROR"),
        };
      }
      return {
        ok: true,
        improved: data.improved,
        player: data.player,
        rank: data.rank,
      };
    } catch (err) {
      const classified = classifyRequestFailure(err, isBrowserOffline());
      return { ok: false, code: classified.code };
    }
  }

  public async fetchLeaderboardResult(
    sort: LeaderboardSort = "score"
  ): Promise<FetchLeaderboardResult> {
    if (isBrowserOffline()) {
      return {
        ok: false,
        code: "OFFLINE",
        error: OFFLINE_ERROR_MESSAGE,
      };
    }
    try {
      const res = await this.fetchWithTimeout(
        `/api/leaderboard?sort=${encodeURIComponent(sort)}&limit=50`,
        {
          headers: this.headers(),
          credentials: "same-origin",
        }
      );
      const data = await safeParseJson<
        LeaderboardSnapshot & { ok?: boolean; code?: string; error?: string }
      >(res);
      if (!res.ok || !data || !Array.isArray(data.entries)) {
        return {
          ok: false,
          code: extractServiceCode(data?.code),
          error:
            data?.error ||
            `Leaderboard server returned HTTP ${res.status}. Please try again in a moment.`,
        };
      }
      return { ok: true, snapshot: data };
    } catch (err) {
      const classified = classifyRequestFailure(err, isBrowserOffline());
      return {
        ok: false,
        code: classified.code,
        error: classified.error,
      };
    }
  }

  public connectRealtime(
    onEvent: (ev: RealtimeLeaderboardEvent) => void,
    onStatus?: (connected: boolean) => void,
    onError?: (code: ServiceErrorCode, error: string) => void
  ): void {
    this.onRealtimeEvent = onEvent;
    this.onConnectionChange = onStatus ?? null;
    this.onRealtimeError = onError ?? null;
    this.closed = false;
    this.openSocket();
  }

  public disconnectRealtime(): void {
    this.closed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
  }

  private startPollingFallback(): void {
    if (this.closed || this.pollTimer !== null) return;
    this.pollTimer = window.setInterval(async () => {
      if (this.closed || document.hidden) return;
      const [scoreRes, speedRes] = await Promise.all([
        this.fetchLeaderboardResult("score"),
        this.fetchLeaderboardResult("speed"),
      ]);
      if (this.closed) return;
      if (scoreRes.ok && speedRes.ok) {
        this.onConnectionChange?.(true);
        this.onRealtimeEvent?.({
          type: "leaderboard:init",
          boards: { score: scoreRes.snapshot, speed: speedRes.snapshot },
          sentAt: Date.now(),
        });
      } else {
        const failed = !scoreRes.ok ? scoreRes : !speedRes.ok ? speedRes : null;
        this.onConnectionChange?.(false);
        if (failed) {
          this.onRealtimeError?.(failed.code, failed.error);
        }
      }
    }, 5000);
  }

  private openSocket(): void {
    if (this.closed) return;
    if (window.location.hostname.endsWith(".vercel.app")) {
      this.startPollingFallback();
      return;
    }
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}/ws/leaderboard`;

    try {
      const ws = new WebSocket(wsUrl);
      this.socket = ws;
      const connectTimeout = window.setTimeout(() => {
        if (ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      }, 3000);

      ws.addEventListener("open", () => {
        window.clearTimeout(connectTimeout);
        this.wsEverOpened = true;
        this.reconnectAttempt = 0;
        if (this.pollTimer !== null) {
          window.clearInterval(this.pollTimer);
          this.pollTimer = null;
        }
        this.onConnectionChange?.(true);
      });

      ws.addEventListener("message", (msg) => {
        try {
          const parsed = JSON.parse(String(msg.data)) as RealtimeLeaderboardEvent;
          if (parsed && (parsed.type === "leaderboard:init" || parsed.type === "leaderboard:update")) {
            this.onRealtimeEvent?.(parsed);
          }
        } catch {
          // Ignore malformed frames
        }
      });

      ws.addEventListener("close", () => {
        window.clearTimeout(connectTimeout);
        this.socket = null;
        this.onConnectionChange?.(false);
        if (this.closed) return;

        // Serverless hosts (like Vercel) do not support persistent WebSockets;
        // switch quietly to lightweight REST polling after the first failed connect.
        if (!this.wsEverOpened) {
          this.startPollingFallback();
          return;
        }

        const delayMs = Math.min(8000, 1000 * Math.pow(2, this.reconnectAttempt));
        this.reconnectAttempt++;
        this.reconnectTimer = window.setTimeout(() => this.openSocket(), delayMs);
      });

      ws.addEventListener("error", () => {
        window.clearTimeout(connectTimeout);
        ws.close();
      });
    } catch {
      this.onConnectionChange?.(false);
      this.startPollingFallback();
    }
  }
}
