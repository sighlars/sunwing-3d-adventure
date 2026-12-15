import http from "node:http";
import path from "node:path";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import { createApiApp, type LeaderboardBroadcastMeta } from "./src/server/apiApp.ts";

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === "production";
const IS_VERCEL = Boolean(process.env.VERCEL);

let broadcastFn: ((event: "run" | "rename", meta: LeaderboardBroadcastMeta) => void) | null = null;

const { app, db } = createApiApp({
  onBroadcast: (event, meta) => {
    broadcastFn?.(event, meta);
  },
});

async function startNodeServer(): Promise<void> {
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

  broadcastFn = (event, meta) => {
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
    app.use(
      express.static(distDir, {
        maxAge: "1y",
        immutable: true,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith(".html")) {
            res.setHeader("Cache-Control", "no-cache");
          }
        },
      })
    );
    app.get("/{*splat}", (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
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

// Never call server.listen() inside Vercel serverless runtime (prevents infinite hangs/timeouts)
if (!IS_VERCEL) {
  void startNodeServer();
}

export default app;
