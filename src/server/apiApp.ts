import express from "express";
import {
  DatabaseConfigError,
  DatabaseUnavailableError,
  SunwingDatabase,
  type LeaderboardSort,
} from "./db.ts";

export interface LeaderboardBroadcastMeta {
  pilot: string;
  score?: number;
  rank?: number;
  isNewBest?: boolean;
}

export interface ApiAppOptions {
  db?: SunwingDatabase;
  onBroadcast?: (event: "run" | "rename", meta: LeaderboardBroadcastMeta) => void;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function getDeviceToken(req: express.Request): { token?: string; fromHeader: boolean } {
  const headerToken = req.header("x-device-id");
  if (headerToken && headerToken.trim().length >= 16) {
    return { token: headerToken.trim(), fromHeader: true };
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.sunwing_device && cookies.sunwing_device.length >= 16) {
    return { token: cookies.sunwing_device, fromHeader: false };
  }
  return { token: undefined, fromHeader: false };
}

function isSameOriginMutation(req: express.Request): boolean {
  const origin = req.header("origin");
  if (!origin) return true;
  const host = (req.header("x-forwarded-host") || req.header("host") || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  if (!host) return false;
  try {
    return new URL(origin).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

function mirrorDeviceCookie(req: express.Request, res: express.Response, token: string): void {
  const isHttps =
    req.secure || req.header("x-forwarded-proto")?.toLowerCase().includes("https") || false;
  const attrs = [
    `sunwing_device=${encodeURIComponent(token)}`,
    "Path=/",
    "Max-Age=31536000",
    "HttpOnly",
  ];
  if (isHttps) {
    attrs.push("Secure", "SameSite=None", "Partitioned");
  } else {
    attrs.push("SameSite=Lax");
  }
  res.setHeader("Set-Cookie", attrs.join("; "));
}

function sendDbError(
  res: express.Response,
  err: unknown,
  extra: Record<string, unknown> = {}
): void {
  if (err instanceof DatabaseConfigError) {
    res.status(503).json({
      ok: false,
      code: err.code,
      error: err.message,
      ...extra,
    });
    return;
  }
  if (err instanceof DatabaseUnavailableError) {
    res.status(503).json({
      ok: false,
      code: err.code,
      error: err.message,
      ...extra,
    });
    return;
  }
  res.status(503).json({
    ok: false,
    code: "DB_UNAVAILABLE",
    error: "Global leaderboard database is temporarily unavailable. Please try again in a moment.",
    ...extra,
  });
}

/**
 * Pure Express API app shared between the local/container server (`server.ts`)
 * and Vercel serverless functions (`api/index.ts`). Never calls `.listen()`.
 */
export function createApiApp(options: ApiAppOptions = {}): {
  app: express.Express;
  db: SunwingDatabase;
} {
  const db = options.db ?? new SunwingDatabase();
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "16kb" }));

  app.get("/api/health", async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      await db.ensureReady();
      res.json({ ok: true, storage: db.storageMode });
    } catch (err) {
      sendDbError(res, err, { storage: db.storageMode });
    }
  });

  app.get("/api/player/me", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const { token } = getDeviceToken(req);
      const player = token ? await db.getPlayerByDevice(token) : null;
      res.json({ ok: true, player });
    } catch (err) {
      sendDbError(res, err, { player: null });
    }
  });

  app.get("/api/player/check", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const username = typeof req.query.username === "string" ? req.query.username : "";
      const { token } = getDeviceToken(req);
      const result = await db.checkUsernameAvailability(username, token);
      res.json(result);
    } catch (err) {
      sendDbError(res, err, {
        available: false,
        ownedBySelf: false,
        normalized: "",
      });
    }
  });

  app.post("/api/player/claim", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const { token, fromHeader } = getDeviceToken(req);
      if (!fromHeader && !isSameOriginMutation(req)) {
        res.status(403).json({ ok: false, error: "Cross-origin request rejected." });
        return;
      }
      const username = req.body?.username;
      const result = await db.claimUsername(token, username);
      if (!result.ok) {
        const status = result.code === "TAKEN" ? 409 : 400;
        res.status(status).json(result);
        return;
      }
      if (token) {
        mirrorDeviceCookie(req, res, token);
      }
      if (result.changed && result.player) {
        options.onBroadcast?.("rename", {
          pilot: result.player.username,
          score: result.player.bestScore,
          rank: result.player.rank ?? undefined,
        });
      }
      res.json(result);
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.get("/api/leaderboard", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const sort: LeaderboardSort = req.query.sort === "speed" ? "speed" : "score";
      const limit = Number(req.query.limit || 50);
      const { token } = getDeviceToken(req);
      const snapshot = await db.getLeaderboard(sort, limit, token);
      res.json(snapshot);
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.post("/api/runs/progress", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const { token, fromHeader } = getDeviceToken(req);
      if (!fromHeader && !isSameOriginMutation(req)) {
        res.status(403).json({ ok: false, error: "Cross-origin request rejected." });
        return;
      }
      const result = await db.recordProgress(token, req.body ?? {});
      if (!result.ok) {
        const status = result.code === "NO_PLAYER" ? 403 : 400;
        res.status(status).json(result);
        return;
      }
      if (token) {
        mirrorDeviceCookie(req, res, token);
      }
      if (result.improved && result.player) {
        options.onBroadcast?.("run", {
          pilot: result.player.username,
          score: result.player.bestScore,
          rank: result.rank,
          isNewBest: true,
        });
      }
      res.json(result);
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.post("/api/runs", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const { token, fromHeader } = getDeviceToken(req);
      if (!fromHeader && !isSameOriginMutation(req)) {
        res.status(403).json({ ok: false, error: "Cross-origin request rejected." });
        return;
      }
      const result = await db.recordRun(token, req.body ?? {});
      if (!result.ok) {
        const status = result.code === "NO_PLAYER" ? 403 : 400;
        res.status(status).json(result);
        return;
      }
      if (token) {
        mirrorDeviceCookie(req, res, token);
      }
      if (result.player) {
        options.onBroadcast?.("run", {
          pilot: result.player.username,
          score: result.player.bestScore,
          rank: result.rank,
          isNewBest: result.isNewBest,
        });
      }
      res.json(result);
    } catch (err) {
      sendDbError(res, err);
    }
  });

  return { app, db };
}
