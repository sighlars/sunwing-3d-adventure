import { existsSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

function resolveDistDir(): string {
  const candidates = [
    path.resolve(process.cwd(), "dist"),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "dist"),
  ];
  for (const dir of candidates) {
    if (existsSync(path.join(dir, "index.html"))) {
      return dir;
    }
  }
  return candidates[0];
}

function mountStaticFrontend(targetApp: express.Express): void {
  const distDir = resolveDistDir();
  targetApp.use(
    express.static(distDir, {
      maxAge: "1y",
      immutable: true,
      setHeaders: (res, filePath) => {
        if (
          filePath.endsWith(".html") ||
          filePath.endsWith("sw.js") ||
          filePath.endsWith(".webmanifest")
        ) {
          res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
        }
      },
    })
  );
  targetApp.get("/{*splat}", (req, res, next) => {
    if (req.path.startsWith("/api/")) {
      next();
      return;
    }
    res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
    res.sendFile(path.join(distDir, "index.html"));
  });
}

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
    void (async () => {
      try {
        const [boardScore, boardSpeed] = await Promise.all([
          db.getLeaderboard("score", 50),
          db.getLeaderboard("speed", 50),
        ]);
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
      } catch {
        // Ignore transient broadcast fetch errors
      }
    })();
  };

  wss.on("connection", (ws) => {
    void (async () => {
      try {
        const [boardScore, boardSpeed] = await Promise.all([
          db.getLeaderboard("score", 50),
          db.getLeaderboard("speed", 50),
        ]);
        if (ws.readyState !== WebSocket.OPEN) return;
        const initPayload = JSON.stringify({
          type: "leaderboard:init",
          boards: {
            score: boardScore,
            speed: boardSpeed,
          },
          sentAt: Date.now(),
        });
        ws.send(initPayload);
      } catch {
        // Ignore transient init errors
      }
    })();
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
    mountStaticFrontend(app);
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

// On Vercel, mount static frontend synchronously (handles Express preset fallback)
// and never call server.listen() (prevents serverless hangs/timeouts).
if (IS_VERCEL) {
  mountStaticFrontend(app);
} else {
  void startNodeServer();
}

export default app;
