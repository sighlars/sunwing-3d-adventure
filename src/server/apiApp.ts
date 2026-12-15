import express from "express";
import { SunwingDatabase, type LeaderboardSort } from "./db.ts";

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

function getDeviceToken(req: express.Request): string | undefined {
  const headerToken = req.header("x-device-id");
  if (headerToken && headerToken.trim().length >= 16) {
    return headerToken.trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.sunwing_device && cookies.sunwing_device.length >= 16) {
    return cookies.sunwing_device;
  }
  return undefined;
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

  app.get("/api/health", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true });
  });

  app.get("/api/player/me", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const token = getDeviceToken(req);
    const player = token ? db.getPlayerByDevice(token) : null;
    res.json({ player });
  });

  app.get("/api/player/check", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const username = typeof req.query.username === "string" ? req.query.username : "";
    const token = getDeviceToken(req);
    const result = db.checkUsernameAvailability(username, token);
    res.json(result);
  });

  app.post("/api/player/claim", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const token = getDeviceToken(req);
    const username = req.body?.username;
    const result = db.claimUsername(token, username);
    if (!result.ok) {
      const status = result.code === "TAKEN" ? 409 : 400;
      res.status(status).json(result);
      return;
    }
    if (token) {
      mirrorDeviceCookie(req, res, token);
    }
    if (result.changed && result.player && result.player.bestScore > 0) {
      options.onBroadcast?.("rename", {
        pilot: result.player.username,
        score: result.player.bestScore,
        rank: result.player.rank ?? undefined,
      });
    }
    res.json(result);
  });

  app.get("/api/leaderboard", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const sort: LeaderboardSort = req.query.sort === "speed" ? "speed" : "score";
    const limit = Number(req.query.limit || 50);
    const token = getDeviceToken(req);
    const snapshot = db.getLeaderboard(sort, limit, token);
    res.json(snapshot);
  });

  app.post("/api/runs", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const token = getDeviceToken(req);
    const result = db.recordRun(token, req.body ?? {});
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
  });

  return { app, db };
}
