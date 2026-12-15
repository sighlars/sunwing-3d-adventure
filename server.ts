import http from "node:http";
import path from "node:path";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import { SunwingDatabase, type LeaderboardSort } from "./src/server/db.ts";

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === "production";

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

async function startServer(): Promise<void> {
  const db = new SunwingDatabase();
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "16kb" }));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url || "/", "http://localhost").pathname;
    if (pathname === "/ws/leaderboard") {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
      return;
    }
    if (IS_PROD) {
      socket.destroy();
    }
  });

  const broadcastLeaderboard = (
    event: "run" | "rename",
    meta: { pilot: string; score?: number; rank?: number; isNewBest?: boolean }
  ) => {
    const boardScore = db.getLeaderboard("score", 50);
    const boardSpeed = db.getLeaderboard("speed", 50);
    const payload = JSON.stringify({
      type: "leaderboard:update",
      event,
      pilot: meta.pilot,
      score: meta.score ?? null,
      rank: meta.rank ?? null,
      isNewBest: Boolean(meta.isNewBest),
      boards: {
        score: boardScore,
        speed: boardSpeed,
      },
      sentAt: Date.now(),
    });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  };

  wss.on("connection", (ws) => {
    const initPayload = JSON.stringify({
      type: "leaderboard:init",
      boards: {
        score: db.getLeaderboard("score", 50),
        speed: db.getLeaderboard("speed", 50),
      },
      sentAt: Date.now(),
    });
    ws.send(initPayload);
  });

  // --- API Routes ---
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/api/player/me", (req, res) => {
    const token = getDeviceToken(req);
    const player = token ? db.getPlayerByDevice(token) : null;
    res.json({ player });
  });

  app.get("/api/player/check", (req, res) => {
    const username = typeof req.query.username === "string" ? req.query.username : "";
    const token = getDeviceToken(req);
    const result = db.checkUsernameAvailability(username, token);
    res.json(result);
  });

  app.post("/api/player/claim", (req, res) => {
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
      broadcastLeaderboard("rename", {
        pilot: result.player.username,
        score: result.player.bestScore,
        rank: result.player.rank ?? undefined,
      });
    }
    res.json(result);
  });

  app.get("/api/leaderboard", (req, res) => {
    const sort: LeaderboardSort = req.query.sort === "speed" ? "speed" : "score";
    const limit = Number(req.query.limit || 50);
    const token = getDeviceToken(req);
    const snapshot = db.getLeaderboard(sort, limit, token);
    res.json(snapshot);
  });

  app.post("/api/runs", (req, res) => {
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
      broadcastLeaderboard("run", {
        pilot: result.player.username,
        score: result.player.bestScore,
        rank: result.rank,
        isNewBest: result.isNewBest,
      });
    }
    res.json(result);
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: {
          server,
        },
        allowedHosts: true,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`SUNWING server listening on http://0.0.0.0:${PORT}`);
  });

  const shutdown = () => {
    wss.close();
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

void startServer();
